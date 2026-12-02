import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/prisma.service';
import { GetOperatorProductivityDto } from '../dto';

/**
 * Одна запись о выработанной продукции конкретным оператором на конкретном станке/этапе.
 * Формируется из MachineOperationHistory (обычные этапы) и PackingTask (финальный этап упаковки).
 */
export interface OperatorProductivityRecord {
  // Оператор
  operatorId: number;
  operatorName: string | null;
  // Номер оператора на станке (из привязки или задачи упаковки)
  operatorNumber: number | null;
  // Этап производства, к которому привязан станок (на котором выполнял задачу)
  stageId: number;
  stageName: string | null;
  // Станок (рабочее место), на котором выполнял задачу
  machineId: number;
  machineName: string | null;
  machineCode: string | null;
  machineLoadUnit: string | null;
  // Задача/операция
  operationId: number;
  // Выполненное количество в единицах измерения станка
  quantityProcessed: number;
  // Время выполнения
  startedAt: Date;
  completedAt: Date;
  // Длительность в секундах
  durationSeconds: number;
}

/**
 * Суммарная выработка одного оператора.
 */
export interface OperatorProductivitySummary {
  operatorId: number;
  operatorName: string | null;
  // Суммарное время авторизации (привязки к станкам) в секундах
  totalAuthorizedSeconds: number;
  // Суммарное выполненное количество (по всем станкам, в разных единицах)
  totalQuantity: number;
  // Сколько раз привязывался к станкам (суммарно по всем станкам)
  bindingCount: number;
  // Детализация по станкам
  machines: Array<{
    machineId: number;
    machineName: string;
    machineCode: string | null;
    loadUnit: string;
    quantityProcessed: number;
    // Сколько раз оператор привязывался к этому станку
    bindingCount: number;
    // Суммарное время привязки к этому станку в секундах
    authorizedSeconds: number;
    // Номера оператора на этом станке (из привязок)
    operatorNumbers: number[];
  }>;
  // Детализация по этапам
  stages: Array<{
    stageId: number;
    stageName: string;
    quantityProcessed: number;
  }>;
}

/**
 * Сервис для расчёта выработки операторов.
 *
 * Данные о выполненной продукции берутся из:
 *  - MachineOperationHistory — обычные этапы производства (operatorId, machineId, routeStageId, quantityProcessed)
 *  - PackingTask + PackingTaskOperator — финальный этап (упаковка), где операторы связаны через junction-таблицу
 *
 * Время авторизации (привязки к станку) берётся из OperatorMachineBinding:
 *  duration = unboundAt - boundAt (для снятых привязок) или now - boundAt (для активных)
 */
@Injectable()
export class OperatorProductivityService {
  constructor(private prisma: PrismaService) {}

  /**
   * Получить данные по выработке операторов с фильтрами.
   *
   * Фильтры: период (startDate/endDate), оператор (operatorId), станок (machineId),
   * этап (stageId), поиск по ФИО (search).
   */
  async getOperatorProductivity(
    dto: GetOperatorProductivityDto,
  ): Promise<OperatorProductivitySummary[]> {
    // Получаем ID только пользователей с ролью «оператор» — фильтруем по ним оба запроса
    const operatorRoleIds = await this.getOperatorIds();

    // Получаем список станков, которые относятся к выбранному этапу.
    // Это защищает фильтр от ситуаций, когда один станок встречается
    // в разных данных маршрутов или его привязка относится к другому участку.
    let stageMachineIds: number[] | null = null;
    if (dto.stageId) {
      const stageMachineRelations = await this.prisma.machineStage.findMany({
        where: { stageId: dto.stageId },
        select: { machineId: true },
      });
      stageMachineIds = Array.from(
        new Set(stageMachineRelations.map((relation) => relation.machineId)),
      );

      if (dto.machineId && !stageMachineIds.includes(dto.machineId)) {
        return [];
      }

      if (stageMachineIds.length === 0) {
        return [];
      }
    }

    // 1. Получаем записи из MachineOperationHistory
    // Даты — опциональные фильтры: если дата не передана, ограничение по периоду не применяется
    // (ищем за всё время). Комбинирование любых фильтров: оператор / станок / этап / период.
    const operationWhere: any = {
      operatorId: { not: null, in: operatorRoleIds },
    };
    const operationDateFilter = this.buildDateFilter(dto);
    if (Object.keys(operationDateFilter).length > 0) {
      operationWhere.completedAt = operationDateFilter;
    }

    if (dto.machineId) {
      operationWhere.machineId = dto.machineId;
    } else if (stageMachineIds) {
      operationWhere.machineId = { in: stageMachineIds };
    }
    if (dto.operatorId) {
      operationWhere.operatorId = dto.operatorId;
    }
    if (dto.stageId) {
      operationWhere.routeStage = { stageId: dto.stageId };
    }

    const operations = await this.prisma.machineOperationHistory.findMany({
      where: operationWhere,
      include: {
        machine: {
          select: {
            machineId: true,
            machineName: true,
            machineCode: true,
            loadUnit: true,
          },
        },
        routeStage: {
          select: {
            stage: {
              select: {
                stageId: true,
                stageName: true,
              },
            },
          },
        },
        operator: {
          select: {
            userId: true,
            userDetail: {
              select: {
                firstName: true,
                lastName: true,
              },
            },
          },
        },
        part: {
          select: {
            finishedLength: true,
            finishedWidth: true,
            thickness: true,
            edgingNameL1: true,
            edgingNameL2: true,
            edgingNameW1: true,
            edgingNameW2: true,
          },
        },
      },
      orderBy: { completedAt: 'desc' },
      take: 10000,
    });

    // 2. Получаем связи станков с этапами для определения этапа каждой записи
    const machineStageRelations = await this.prisma.machineStage.findMany({
      include: {
        machine: {
          select: {
            machineId: true,
            machineName: true,
            machineCode: true,
            loadUnit: true,
          },
        },
        stage: true,
      },
    });
    const machineStageMap = new Map<number, any>();
    for (const ms of machineStageRelations) {
      machineStageMap.set(ms.machineId, {
        machineId: ms.machineId,
        machineName: ms.machine.machineName,
        machineCode: ms.machine.machineCode,
        loadUnit: ms.machine.loadUnit,
        stageId: ms.stageId,
        stageName: ms.stage.stageName,
      });
    }

    // 3. Получаем задачи упаковки для станков выбранного этапа.
    // Станки упаковки включаются только тогда, когда они действительно
    // привязаны к запрошенному stageId.
    const packingMachineIds: number[] | null = dto.machineId
      ? [dto.machineId]
      : stageMachineIds;

    const skipPackingTasks =
      packingMachineIds === null
        ? dto.machineId !== undefined && !machineStageMap.has(dto.machineId)
        : packingMachineIds.length === 0;

    let packingTasks: any[] = [];

    if (!skipPackingTasks) {
      const packingWhere: any = {
        completedQuantity: { gt: 0 },
      };
      const packingDateFilter = this.buildDateFilter(dto);
      if (Object.keys(packingDateFilter).length > 0) {
        packingWhere.completedAt = packingDateFilter;
      }
      if (dto.operatorId) {
        packingWhere.operators = { some: { userId: dto.operatorId } };
      } else if (operatorRoleIds.length > 0) {
        packingWhere.operators = { some: { userId: { in: operatorRoleIds } } };
      }
      if (packingMachineIds) {
        packingWhere.machineId = packingMachineIds.length === 1
          ? packingMachineIds[0]
          : { in: packingMachineIds };
      }

      packingTasks = await this.prisma.packingTask.findMany({
        where: packingWhere,
        include: {
          operators: {
            select: {
              userId: true,
              operatorNumber: true,
              operator: {
                select: {
                  userDetail: {
                    select: {
                      firstName: true,
                      lastName: true,
                    },
                  },
                },
              },
            },
          },
          machine: {
            select: {
              machineId: true,
              machineName: true,
              machineCode: true,
              loadUnit: true,
            },
          },
          package: {
            select: {
              composition: {
                select: {
                  finishedLength: true,
                  finishedWidth: true,
                  thickness: true,
                  edgingNameL1: true,
                  edgingNameL2: true,
                  edgingNameW1: true,
                  edgingNameW2: true,
                  quantityPerPackage: true,
                },
              },
            },
          },
        },
        orderBy: { completedAt: 'desc' },
        take: 10000,
      });
    }

    // 4. Формируем плоский список записей о выработке
    const records: OperatorProductivityRecord[] = [];

    for (const op of operations) {
      if (!op.operatorId) continue;
      const operatorName = op.operator
        ? `${op.operator.userDetail?.firstName ?? ''} ${op.operator.userDetail?.lastName ?? ''}`.trim() || null
        : null;

      records.push({
        operatorId: op.operatorId,
        operatorName,
        operatorNumber: null,
        stageId: op.routeStage?.stage?.stageId ?? 0,
        stageName: op.routeStage?.stage?.stageName ?? null,
        machineId: op.machine.machineId,
        machineName: op.machine.machineName,
        machineCode: op.machine.machineCode,
        machineLoadUnit: op.machine.loadUnit,
        operationId: op.operationId,
        quantityProcessed: this.calculateQuantityInMachineUnit(
          op.machine.loadUnit,
          Number(op.quantityProcessed),
          op.part,
        ),
        startedAt: op.startedAt,
        completedAt: op.completedAt,
        durationSeconds: op.duration,
      });
    }

    for (const task of packingTasks) {
      // Для каждого оператора в задаче упаковки
      for (const op of task.operators) {
        // Если запрошен конкретный оператор — пропускаем записи других операторов
        if (dto.operatorId && op.userId !== dto.operatorId) continue;
        // Пропускаем операторов, не имеющих роли «оператор»
        if (!operatorRoleIds.includes(op.userId)) continue;

        const machineInfo = machineStageMap.get(task.machineId);
        const operatorName = op.operator
          ? `${op.operator.userDetail?.firstName ?? ''} ${op.operator.userDetail?.lastName ?? ''}`.trim() || null
          : null;

        records.push({
          operatorId: op.userId,
          operatorName,
          operatorNumber: op.operatorNumber ?? null,
          stageId: machineInfo?.stageId ?? 0,
          stageName: machineInfo?.stageName ?? 'Упаковка',
          machineId: task.machine.machineId,
          machineName: task.machine.machineName,
          machineCode: task.machine.machineCode,
          machineLoadUnit: task.machine.loadUnit,
          operationId: task.taskId,
          quantityProcessed: this.calculatePackingQuantityInMachineUnit(
            task.machine.loadUnit,
            Number(task.completedQuantity),
            task.package?.composition ?? [],
          ),
          startedAt: task.assignedAt,
          completedAt: task.completedAt || task.assignedAt,
          durationSeconds: task.completedAt
            ? Math.floor(
                (task.completedAt.getTime() - task.assignedAt.getTime()) / 1000,
              )
            : 0,
        });
      }
    }

    // 5. Применяем фильтр по поиску по ФИО
    let filteredRecords = records;
    if (dto.search) {
      const search = dto.search.toLowerCase();
      filteredRecords = filteredRecords.filter((r) =>
        r.operatorName?.toLowerCase().includes(search),
      );
    }

    // 7. Группируем по операторам
    const operatorsMap = new Map<number, OperatorProductivitySummary>();
    for (const rec of filteredRecords) {
      if (!operatorsMap.has(rec.operatorId)) {
        operatorsMap.set(rec.operatorId, {
          operatorId: rec.operatorId,
          operatorName: rec.operatorName,
          totalAuthorizedSeconds: 0,
          totalQuantity: 0,
          bindingCount: 0,
          machines: [],
          stages: [],
        });
      }
      const summary = operatorsMap.get(rec.operatorId)!;
      summary.totalQuantity += rec.quantityProcessed;

      // Детализация по станкам
      let machineEntry = summary.machines.find(
        (m) => m.machineId === rec.machineId,
      );
      if (!machineEntry) {
        machineEntry = {
          machineId: rec.machineId,
          machineName: rec.machineName ?? '',
          machineCode: rec.machineCode,
          loadUnit: rec.machineLoadUnit ?? '',
          quantityProcessed: 0,
          bindingCount: 0,
          authorizedSeconds: 0,
          operatorNumbers: [],
        };
        summary.machines.push(machineEntry);
      }
      machineEntry.quantityProcessed += rec.quantityProcessed;
      // Добавляем номер оператора из записи (упаковка)
      if (rec.operatorNumber != null && !machineEntry.operatorNumbers.includes(rec.operatorNumber)) {
        machineEntry.operatorNumbers.push(rec.operatorNumber);
      }

      // Детализация по этапам
      let stageEntry = summary.stages.find(
        (s) => s.stageId === rec.stageId,
      );
      if (!stageEntry) {
        stageEntry = {
          stageId: rec.stageId,
          stageName: rec.stageName ?? '',
          quantityProcessed: 0,
        };
        summary.stages.push(stageEntry);
      }
      stageEntry.quantityProcessed += rec.quantityProcessed;
    }

    // 8. Получаем время авторизации (привязки к станкам) для каждого оператора
    const operatorIds = Array.from(operatorsMap.keys());
    if (operatorIds.length > 0) {
      const bindingWhere: any = {
        userId: { in: operatorIds },
      };

      if (dto.machineId) {
        bindingWhere.machineId = dto.machineId;
      } else if (stageMachineIds) {
        bindingWhere.machineId = { in: stageMachineIds };
      }

      const bindingDateFilter = this.buildDateFilter(dto);
      if (bindingDateFilter.gte || bindingDateFilter.lte) {
        const overlapConditions: any[] = [{ unboundAt: null }];

        if (bindingDateFilter.gte) {
          overlapConditions.push({ unboundAt: { gte: bindingDateFilter.gte } });
        }

        bindingWhere.OR = overlapConditions;

        if (bindingDateFilter.lte) {
          bindingWhere.boundAt = { lte: bindingDateFilter.lte };
        } else {
          bindingWhere.boundAt = { lte: new Date() };
        }
      }

      const bindings = await this.prisma.operatorMachineBinding.findMany({
        where: bindingWhere,
        select: {
          userId: true,
          machineId: true,
          operatorNumber: true,
          boundAt: true,
          unboundAt: true,
          isActive: true,
          machine: {
            select: {
              machineName: true,
              machineCode: true,
              loadUnit: true,
            },
          },
        },
      });

      const bindingCountByOperator = new Map<number, number>();
      for (const b of bindings) {
        // Считаем длительность привязки с ограничением выбранным периодом.
        let bindingStart = b.boundAt;
        let bindingEnd = b.unboundAt ?? new Date();

        if (bindingDateFilter.gte && bindingStart < bindingDateFilter.gte) {
          bindingStart = bindingDateFilter.gte;
        }
        if (bindingDateFilter.lte && bindingEnd > bindingDateFilter.lte) {
          bindingEnd = bindingDateFilter.lte;
        }

        if (bindingEnd < bindingStart) {
          continue;
        }

        const duration = Math.floor(
          (bindingEnd.getTime() - bindingStart.getTime()) / 1000,
        );
        const summary = operatorsMap.get(b.userId);
        if (summary) {
          summary.totalAuthorizedSeconds += duration;

          // Находим или создаём запись станка для привязки
          let machineEntry = summary.machines.find(
            (m) => m.machineId === b.machineId,
          );
          if (!machineEntry) {
            // Станок есть в привязках, но нет в выработке — добавляем с данными из привязки
            machineEntry = {
              machineId: b.machineId,
              machineName: b.machine.machineName ?? '',
              machineCode: b.machine.machineCode ?? null,
              loadUnit: b.machine.loadUnit ?? '',
              quantityProcessed: 0,
              bindingCount: 0,
              authorizedSeconds: 0,
              operatorNumbers: [],
            };
            summary.machines.push(machineEntry);
          }
          // Добавляем время и счётчик привязок к конкретному станку
          machineEntry.authorizedSeconds += duration;
          machineEntry.bindingCount += 1;
          // Добавляем номер оператора
          if (!machineEntry.operatorNumbers.includes(b.operatorNumber)) {
            machineEntry.operatorNumbers.push(b.operatorNumber);
          }
        }
        const count = bindingCountByOperator.get(b.userId) || 0;
        bindingCountByOperator.set(b.userId, count + 1);
      }

      for (const summary of operatorsMap.values()) {
        summary.bindingCount = bindingCountByOperator.get(summary.operatorId) || 0;
      }
    }

    // 9. Сортируем по убыванию суммарной выработки
    return Array.from(operatorsMap.values()).sort(
      (a, b) => b.totalQuantity - a.totalQuantity,
    );
  }

  /**
   * Формирует фильтр по дате из DTO для использования в where-условии Prisma.
   *
   * Правила:
   * - startDate → gte (включительно с начала дня)
   * - endDate → lte (включительно до конца дня)
   * - если поле не передано, соответствующее ограничение НЕ добавляется,
   *   что позволяет искать за всё время при отсутствии дат.
   */
  private buildDateFilter(
    dto: GetOperatorProductivityDto,
  ): Record<string, Date> {
    const filter: Record<string, Date> = {};

    if (dto.startDate) {
      const start = new Date(dto.startDate);
      start.setHours(0, 0, 0, 0);
      filter.gte = start;
    }

    if (dto.endDate) {
      const end = new Date(dto.endDate);
      end.setHours(23, 59, 59, 999);
      filter.lte = end;
    }

    return filter;
  }

  /**
   * Получить ID всех пользователей с ролью «оператор».
   * Используется для фильтрации записей о выработке — показываем только операторов.
   */
  private async getOperatorIds(): Promise<number[]> {
    const roles = await this.prisma.userRole.findMany({
      where: {
        role: { roleName: 'operator' },
      },
      select: { userId: true },
    });
    return roles.map((r) => r.userId);
  }

  /**
   * Получить список сотрудников с ролью «оператор».
   * Возвращает ФИО и должность каждого оператора.
   */
  async getOperators(): Promise<Array<{ userId: number; fullName: string; position: string | null }>> {
    const operators = await this.prisma.user.findMany({
      where: {
        userRoles: {
          some: {
            role: {
              roleName: 'operator',
            },
          },
        },
      },
      select: {
        userId: true,
        userDetail: {
          select: {
            firstName: true,
            lastName: true,
            position: true,
          },
        },
      },
      orderBy: {
        userDetail: {
          lastName: 'asc',
        },
      },
    });

    return operators.map((op) => ({
      userId: op.userId,
      fullName:
        `${op.userDetail?.firstName ?? 'Неизвестно'} ${op.userDetail?.lastName ?? ''}`.trim(),
      position: op.userDetail?.position ?? null,
    }));
  }

  /**
   * Получить список этапов производства 1-го уровня.
   * Возвращает ID, название и флаг финального этапа (упаковка).
   */
  async getStages(): Promise<Array<{ stageId: number; stageName: string; finalStage: boolean }>> {
    const stages = await this.prisma.productionStageLevel1.findMany({
      orderBy: { stageName: 'asc' },
    });

    return stages.map((s) => ({
      stageId: s.stageId,
      stageName: s.stageName,
      finalStage: s.finalStage,
    }));
  }

  /**
   * Получить список станков (рабочих мест).
   * Возвращает ID, название, код и единица измерения каждого станка.
   */
  async getMachines(): Promise<Array<{ machineId: number; machineName: string; machineCode: string | null; loadUnit: string }>> {
    const machines = await this.prisma.machine.findMany({
      orderBy: { machineName: 'asc' },
    });

    return machines.map((m) => ({
      machineId: m.machineId,
      machineName: m.machineName,
      machineCode: m.machineCode,
      loadUnit: m.loadUnit,
    }));
  }

  /**
   * Рассчитывает количество в единицах измерения станка.
   * Учитывает, что часть операций может не иметь деталей (например, для простых операций).
   */
  private calculateQuantityInMachineUnit(
    machineUnit: string | null,
    quantityInPieces: number,
    part: any,
  ): number {
    if (!part || !Number.isFinite(quantityInPieces)) return 0;

    const unit = (machineUnit ?? '').trim().toLowerCase();
    const pieces = Number(quantityInPieces) || 0;

    if (unit === 'шт' || unit === 'pcs' || unit === 'шт.' || unit === '') {
      return pieces;
    }

    const length = Number(part.finishedLength || 0);
    const width = Number(part.finishedWidth || 0);
    const thickness = Number(part.thickness || 0);

    if (unit === 'м²' || unit === 'м2') {
      return length > 0 && width > 0
        ? (length * width * pieces) / 1000000
        : 0;
    }

    if (unit === 'м³' || unit === 'м3') {
      return length > 0 && width > 0 && thickness > 0
        ? (length * width * thickness * pieces) / 1000000000
        : 0;
    }

    if (unit === 'м') {
      return length > 0 ? (length * pieces) / 1000 : 0;
    }

    if (unit === 'м кромки' || unit === 'м обработки торца') {
      let edgeLength = 0;
      if (part.edgingNameL1) edgeLength += length;
      if (part.edgingNameL2) edgeLength += length;
      if (part.edgingNameW1) edgeLength += width;
      if (part.edgingNameW2) edgeLength += width;
      return edgeLength > 0 ? (edgeLength * pieces) / 1000 : 0;
    }

    // Неизвестную единицу не считаем допустимым пересчётом — считаем в штуках.
    return pieces;
  }

  /**
   * Рассчитывает количество в единицах измерения станка на основании состава упаковки.
   * Учитывает, что часть упаковок может не иметь состава (например, для простых упаковок).
   */
  private calculatePackingQuantityInMachineUnit(
    machineUnit: string | null,
    completedPackages: number,
    composition: any[],
  ): number {
    const unit = (machineUnit ?? '').trim().toLowerCase();
    const packages = Number(completedPackages) || 0;

    if (unit === 'шт' || unit === 'pcs' || unit === 'шт.' || unit === '') {
      return packages;
    }

    return (composition ?? []).reduce((total, item) => {
      const piecesPerPackage = Number(item.quantityPerPackage || 0);
      const pieces = piecesPerPackage * packages;
      return total + this.calculateQuantityInMachineUnit(unit, pieces, item);
    }, 0);
  }
}
