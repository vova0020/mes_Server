import {
  Controller,
  Get,
  Post,
  Put,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { MasterOperatorBindingService } from '../services/master-operator-binding.service';
import {
  GetMasterSegmentsQueryDto,
  GetSegmentMachinesQueryDto,
  GetOperatorsQueryDto,
  MasterBindOperatorDto,
  MasterUnbindOperatorDto,
  MasterChangeOperatorNumberDto,
  MasterSegmentResponseDto,
  SegmentMachineWithOperatorsDto,
  OperatorInfoDto,
  MasterBindOperatorResponseDto,
  MasterUnbindOperatorResponseDto,
  MasterChangeNumberResponseDto,
} from '../dto/master-operator-binding.dto';

@ApiTags('Привязка операторов мастером')
@Controller('machins/master/operator-binding')
export class MasterOperatorBindingController {
  private readonly logger = new Logger(MasterOperatorBindingController.name);

  constructor(
    private readonly masterOperatorBindingService: MasterOperatorBindingService,
  ) {}

  /**
   * 1) Получить список участков, доступных мастеру
   * GET /machins/master/operator-binding/segments?masterId=1
   */
  @Get('segments')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Получить участки мастера',
    description:
      'Возвращает список производственных участков (этапов 1-го уровня), к которым привязан мастер',
  })
  @ApiQuery({
    name: 'masterId',
    required: true,
    type: Number,
    description: 'ID мастера (пользователя)',
  })
  @ApiResponse({
    status: 200,
    description: 'Список участков мастера',
    type: [MasterSegmentResponseDto],
  })
  @ApiResponse({ status: 404, description: 'Пользователь не найден' })
  async getMasterSegments(
    @Query() query: GetMasterSegmentsQueryDto,
  ): Promise<MasterSegmentResponseDto[]> {
    this.logger.log(
      `GET /machins/master/operator-binding/segments - masterId: ${query.masterId}`,
    );
    return this.masterOperatorBindingService.getMasterSegments(query.masterId);
  }

  /**
   * 2) Получить станки участка с информацией о привязанных операторах
   * GET /machins/master/operator-binding/machines?stageId=1
   */
  @Get('machines')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Получить станки участка с операторами',
    description:
      'Возвращает станки указанного участка с информацией о привязанных операторах: статус, код, название, количество операторов, данные операторов и время привязки',
  })
  @ApiQuery({
    name: 'stageId',
    required: true,
    type: Number,
    description: 'ID участка (этапа 1-го уровня)',
  })
  @ApiResponse({
    status: 200,
    description: 'Список станков с операторами',
    type: [SegmentMachineWithOperatorsDto],
  })
  @ApiResponse({ status: 404, description: 'Участок не найден' })
  async getSegmentMachines(
    @Query() query: GetSegmentMachinesQueryDto,
  ): Promise<SegmentMachineWithOperatorsDto[]> {
    this.logger.log(
      `GET /machins/master/operator-binding/machines - stageId: ${query.stageId}`,
    );
    return this.masterOperatorBindingService.getSegmentMachinesWithOperators(
      query.stageId,
    );
  }

  /**
   * 3) Получить список всех операторов
   * GET /machins/master/operator-binding/operators?stageId=1
   */
  @Get('operators')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Получить список операторов',
    description:
      'Возвращает пользователей с ролью «Оператор» с информацией о текущей привязке к станку',
  })
  @ApiQuery({
    name: 'stageId',
    required: false,
    type: Number,
    description: 'ID участка для фильтрации (необязательно)',
  })
  @ApiResponse({
    status: 200,
    description: 'Список операторов',
    type: [OperatorInfoDto],
  })
  async getOperators(
    @Query() query: GetOperatorsQueryDto,
  ): Promise<OperatorInfoDto[]> {
    this.logger.log(
      `GET /machins/master/operator-binding/operators${query.stageId ? ` - stageId: ${query.stageId}` : ''}`,
    );
    return this.masterOperatorBindingService.getOperators(query.stageId);
  }

  /**
   * 4) Привязать оператора к станку
   * POST /machins/master/operator-binding/bind
   */
  @Post('bind')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Привязать оператора к станку',
    description:
      'Мастер привязывает оператора к станку. Можно указать номер оператора — если номер занят, остальные сдвигаются.',
  })
  @ApiResponse({
    status: 200,
    description: 'Оператор успешно привязан',
    type: MasterBindOperatorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Оператор или станок не найден',
  })
  @ApiResponse({
    status: 409,
    description: 'Оператор уже привязан к другому станку',
  })
  async bindOperator(
    @Body() dto: MasterBindOperatorDto,
  ): Promise<MasterBindOperatorResponseDto> {
    this.logger.log(
      `POST /machins/master/operator-binding/bind - operatorId: ${dto.operatorId}, machineId: ${dto.machineId}, operatorNumber: ${dto.operatorNumber || 'auto'}`,
    );
    return this.masterOperatorBindingService.bindOperatorToMachine(
      dto.operatorId,
      dto.machineId,
      dto.operatorNumber,
    );
  }

  /**
   * 5) Отвязать оператора от станка
   * POST /machins/master/operator-binding/unbind
   */
  @Post('unbind')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Отвязать оператора от станка',
    description: 'Мастер отвязывает оператора от станка',
  })
  @ApiResponse({
    status: 200,
    description: 'Оператор успешно отвязан',
    type: MasterUnbindOperatorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Привязка не найдена',
  })
  async unbindOperator(
    @Body() dto: MasterUnbindOperatorDto,
  ): Promise<MasterUnbindOperatorResponseDto> {
    this.logger.log(
      `POST /machins/master/operator-binding/unbind - operatorId: ${dto.operatorId}, machineId: ${dto.machineId}`,
    );
    return this.masterOperatorBindingService.unbindOperatorFromMachine(
      dto.operatorId,
      dto.machineId,
    );
  }

  /**
   * 6) Изменить номер оператора на станке
   * PUT /machins/master/operator-binding/change-number
   */
  @Put('change-number')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Изменить номер оператора на станке',
    description:
      'Изменяет порядковый номер оператора на станке. Если новый номер занят, операторы с этим и большими номерами сдвигаются на +1.',
  })
  @ApiResponse({
    status: 200,
    description: 'Номер оператора изменён',
    type: MasterChangeNumberResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Оператор не привязан к станку',
  })
  async changeOperatorNumber(
    @Body() dto: MasterChangeOperatorNumberDto,
  ): Promise<MasterChangeNumberResponseDto> {
    this.logger.log(
      `PUT /machins/master/operator-binding/change-number - operatorId: ${dto.operatorId}, machineId: ${dto.machineId}, newNumber: ${dto.newOperatorNumber}`,
    );
    return this.masterOperatorBindingService.changeOperatorNumber(
      dto.operatorId,
      dto.machineId,
      dto.newOperatorNumber,
    );
  }
}
