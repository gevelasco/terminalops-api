import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { uploadFileMulterOptions } from 'src/common/file/upload-file.multer';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { LoggedUser } from '../decorators/logged-user.decorator';
import { AuthGuard } from '../guards/auth/auth.guard';
import type AuthUser from '../types/auth-user.type';
import { AddIncidentDto } from './dto/add-incident.dto';
import { CancelTripDto } from './dto/cancel-trip.dto';
import { UpdateActualScheduleDto } from './dto/update-actual-schedule.dto';
import { UpdateTripDto } from './dto/update-trip.dto';
import { UploadTripDocumentDto } from './dto/upload-trip-document.dto';
import { rejectClientTripStatusMutation } from './trip-status-lock.util';
import { APP_MODULE_CODES } from '../common/constants/app-modules';
import {
  assertModuleRead,
  assertModuleWrite,
} from '../common/utils/module-permission.util';
import { TRIP_DOCUMENT_KINDS } from './trip-document.constants';
import { GetTripQueryDto } from './dto/get-trip-query.dto';
import { TripsService } from './trips.service';

@ApiTags('trips')
@ApiBearerAuth('access-token')
@Controller('trips')
@UseGuards(AuthGuard)
export class TripsController {
  constructor(
    private readonly service: TripsService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get(':tripId/details')
  @ApiOperation({
    summary:
      'Detalle de drawer: la misma forma que GET /trips/:id, con placas/licencia/tarifa/centro de esa maniobra',
  })
  async findDetails(
    @Param('tripId', ParseIntPipe) tripId: number,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleRead(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.findOne(companyId, tripId);
  }

  @Get(':tripId')
  @ApiOperation({
    summary: 'Detalle de maniobra',
    description:
      'Query `view=expense-relations`: solo vínculos unidad/operador/equipo (gastos).',
  })
  async findOne(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Query() query: GetTripQueryDto,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleRead(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    if (query.view === 'expense-relations') {
      return this.service.findOneForExpenseRelations(companyId, tripId);
    }
    return this.service.findOne(companyId, tripId);
  }

  @Patch(':tripId')
  async update(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Body() dto: UpdateTripDto,
    @Req() req: Request,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    rejectClientTripStatusMutation(req.body as Record<string, unknown>);
    return this.service.update(companyId, tripId, dto, req.body as Record<string, unknown>, user);
  }

  @Post(':tripId/cancel')
  @ApiOperation({ summary: 'Cancel maniobra' })
  async cancel(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Body() dto: CancelTripDto,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.cancel(companyId, tripId, dto);
  }

  @Post(':tripId/incidents')
  async addIncident(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Body() dto: AddIncidentDto,
    @LoggedUser() user: AuthUser,
  ) {
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.addIncident(companyId, tripId, dto, user);
  }

  @Post(':tripId/incidents/:incidentId/images')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', uploadFileMulterOptions))
  async uploadIncidentImage(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Param('incidentId', ParseIntPipe) incidentId: number,
    @UploadedFile() file: Express.Multer.File,
    @LoggedUser() user: AuthUser,
  ) {
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.uploadIncidentImage(
      companyId,
      tripId,
      incidentId,
      file,
      user,
    );
  }

  @Get(':tripId/incidents/:incidentId/images/:imageId/download')
  async downloadIncidentImage(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Param('incidentId', ParseIntPipe) incidentId: number,
    @Param('imageId', ParseIntPipe) imageId: number,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleRead(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.downloadIncidentImage(
      companyId,
      tripId,
      incidentId,
      imageId,
    );
  }

  @Patch(':tripId/actual-schedule')
  @ApiOperation({ summary: 'Update actual schedule dates for in-transit maniobra' })
  async updateActualSchedule(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Body() dto: UpdateActualScheduleDto,
    @Req() req: Request,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.updateActualSchedule(
      companyId,
      tripId,
      dto,
      req.body as Record<string, unknown>,
      user,
    );
  }

  @Patch(':tripId/client-collected')
  async setClientCollected(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Body('collected') collected: boolean,
    @Body('collectedAt') collectedAt: string | undefined,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.setClientCollected(
      companyId,
      tripId,
      collected,
      user,
      collectedAt,
    );
  }

  @Post(':tripId/documents')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'documentKind'],
      properties: {
        file: { type: 'string', format: 'binary' },
        documentKind: {
          type: 'string',
          enum: [...TRIP_DOCUMENT_KINDS],
        },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', uploadFileMulterOptions))
  async uploadDocument(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Body() dto: UploadTripDocumentDto,
    @UploadedFile() file: Express.Multer.File,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.uploadDocument(
      companyId,
      tripId,
      dto.documentKind,
      file,
      user,
    );
  }

  @Get(':tripId/documents/:documentId/download')
  async downloadDocument(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleRead(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.downloadDocument(companyId, tripId, documentId);
  }

  @Delete(':tripId/documents/:documentId')
  async removeDocument(
    @Param('tripId', ParseIntPipe) tripId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.removeDocument(companyId, tripId, documentId);
  }

  @Delete(':tripId')
  @ApiOperation({
    summary: 'Eliminar maniobra (soft delete, solo administrador)',
  })
  async remove(
    @Param('tripId', ParseIntPipe) tripId: number,
    @LoggedUser() user: AuthUser,
  ) {
    assertModuleWrite(user, APP_MODULE_CODES.TRIPS);
    const companyId = await this.tenantContext.resolveInternalIdFromAuthUser(user);
    return this.service.softDelete(companyId, tripId, user);
  }
}
