import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/prisma.service';
import { WorkMonitorOperatorDto } from '../dto/work-monitor.dto';

/**
 * Сервис для монитора персонала.
 * Возвращает данные об операторах (роль 'operator'), привязанных к станкам
 * за текущие сутки (по времени Moscow, UTC+3).
 */
@Injectable()
export class OperatorWorkMonitorService {
  // Смещение времени Moscow (UTC+3) в миллисекундах
  private readonly MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;

  constructor(private prisma: PrismaService) {}

  /**
   * Возвращает список операторов с информацией об их текущей привязке
   * к станку (если привязка была совершена за текущие сутки).
   */
  async getOperatorStatus(): Promise<WorkMonitorOperatorDto[]> {
    const now = new Date();
    const startOfDayUtc = this.getStartOfDayMoscowAsUtc(now);

    // Текущая привязка оператора не ограничивается началом текущего дня:
    // открытая привязка может быть начата вчера.
    const activeBindings = await this.prisma.operatorMachineBinding.findMany({
      where: {
        isActive: true,
        unboundAt: null,
      },
      include: {
        user: {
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
        machine: {
          select: {
            machineId: true,
            machineName: true,
            machinesStages: {
              select: {
                stage: {
                  select: {
                    stageId: true,
                    stageName: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    // Строим карту привязок по userId для быстрого доступа
    const bindingByUser = new Map<number, (typeof activeBindings)[number]>();
    for (const binding of activeBindings) {
      bindingByUser.set(binding.userId, binding);
    }

    // Все пользователи с ролью 'operator'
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
          },
        },
      },
      orderBy: [
        { userDetail: { lastName: 'asc' } },
        { userDetail: { firstName: 'asc' } },
      ],
    });

    const operatorIds = operators.map((operator) => operator.userId);

    // Суммарная длительность привязок за сегодняшние сутки:
    // завершённые привязки + истекшая часть открытой привязки.
    // isActive и отсутствие isActive не влияют на расчёт.
    const totalBindings = operatorIds.length
      ? await this.prisma.operatorMachineBinding.findMany({
          where: {
            userId: { in: operatorIds },
            boundAt: { lte: now },
            OR: [{ unboundAt: null }, { unboundAt: { gte: startOfDayUtc } }],
          },
          select: {
            userId: true,
            boundAt: true,
            unboundAt: true,
          },
        })
      : [];

    const totalBoundSecondsByUser = new Map<number, number>();
    for (const binding of totalBindings) {
      const bindingStart =
        binding.boundAt < startOfDayUtc ? startOfDayUtc : binding.boundAt;
      const bindingEnd = binding.unboundAt
        ? binding.unboundAt < now
          ? binding.unboundAt
          : now
        : now;

      if (bindingEnd <= bindingStart) {
        continue;
      }

      const durationSeconds = Math.floor(
        (bindingEnd.getTime() - bindingStart.getTime()) / 1000,
      );
      totalBoundSecondsByUser.set(
        binding.userId,
        (totalBoundSecondsByUser.get(binding.userId) ?? 0) + durationSeconds,
      );
    }

    return operators.map((operator) => {
      const binding = bindingByUser.get(operator.userId);
      const lastName = operator.userDetail?.lastName ?? '';
      const firstName = operator.userDetail?.firstName ?? '';

      if (!binding) {
        return {
          userId: operator.userId,
          lastName,
          firstName,
          initials: this.computeInitials(lastName, firstName),
          isBound: false,
          machineName: null,
          stageName: null,
          operatorNumber: null,
          boundAt: null,
          totalBoundSecondsToday:
            totalBoundSecondsByUser.get(operator.userId) ?? 0,
        };
      }

      const stageName =
        binding.machine.machinesStages?.[0]?.stage?.stageName ?? null;

      return {
        userId: binding.userId,
        lastName,
        firstName,
        initials: this.computeInitials(
          binding.user.userDetail?.lastName ?? '',
          binding.user.userDetail?.firstName ?? '',
        ),
        isBound: true,
        machineName: binding.machine.machineName,
        stageName,
        operatorNumber: binding.operatorNumber,
        boundAt: binding.boundAt.toISOString(),
        totalBoundSecondsToday:
          totalBoundSecondsByUser.get(binding.userId) ?? 0,
      };
    });
  }

  /**
   * Вычисляет инициалы (первая буква фамилии и имени) для аватара.
   */
  private computeInitials(lastName: string, firstName: string): string {
    const parts = [lastName, firstName].filter((part) => part?.length > 0);
    return parts
      .map((part) => part.trim().charAt(0).toUpperCase())
      .join('')
      .slice(0, 2);
  }

  /**
   * Возвращает начало текущих суток по времени Moscow (UTC+3) в виде Date (UTC).
   */
  private getStartOfDayMoscowAsUtc(now: Date): Date {
    // Переводим в время Moscow
    const moscowTime = new Date(now.getTime() + this.MOSCOW_OFFSET_MS);
    const startOfMoscowDay = new Date(moscowTime);
    startOfMoscowDay.setHours(0, 0, 0, 0);
    // Переводим обратно в UTC
    const utcStart = new Date(
      startOfMoscowDay.getTime() - this.MOSCOW_OFFSET_MS,
    );
    return utcStart;
  }
}
