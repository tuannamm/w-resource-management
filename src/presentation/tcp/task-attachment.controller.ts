import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { CurrentActor } from '@lib-infrastructure/gateway-rpc/worker';
import { TaskAttachmentHandler } from '../../application/attachments/task-attachment.handler';
import {
  ConfirmTaskAttachmentInput,
  DeleteTaskAttachmentInput,
  GetTaskAttachmentUrlInput,
  ListTaskAttachmentsInput,
  PrepareTaskAttachmentInput,
} from './dto/task-attachment.dto';
import { ResourceErrorFilter } from './filters/resource-error.filter';

/** TCP RPC endpoints for task attachment operations proxied to w-file-management. */
@Controller()
@UseFilters(ResourceErrorFilter)
export class TaskAttachmentController {
  constructor(private readonly attachments: TaskAttachmentHandler) {}

  @MessagePattern('resource.tasks.attachments.prepare')
  prepare(
    @Payload() input: PrepareTaskAttachmentInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.attachments.prepare(actor, input.taskId, {
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
    });
  }

  @MessagePattern('resource.tasks.attachments.confirm')
  confirm(
    @Payload() input: ConfirmTaskAttachmentInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.attachments.confirm(actor, input.taskId, input.fileId);
  }

  @MessagePattern('resource.tasks.attachments.list')
  list(
    @Payload() input: ListTaskAttachmentsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.attachments.list(actor, input.taskId);
  }

  @MessagePattern('resource.tasks.attachments.url')
  url(
    @Payload() input: GetTaskAttachmentUrlInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.attachments.downloadUrl(
      actor,
      input.taskId,
      input.fileId,
      input.disposition ?? 'attachment',
    );
  }

  @MessagePattern('resource.tasks.attachments.delete')
  delete(
    @Payload() input: DeleteTaskAttachmentInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.attachments.delete(actor, input.taskId, input.fileId);
  }
}
