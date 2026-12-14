export type FileDisposition = 'attachment' | 'inline';

export interface FileOwnerScope {
  ownerType: string;
  ownerId: string;
}

export interface PrepareFileUploadInput extends FileOwnerScope {
  actorId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface PreparedFileUpload {
  fileId: string;
  upload: {
    url: string;
    fields: Record<string, string>;
  };
  expiresAt: string;
}

export interface FileView {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

export interface FileTargetInput extends FileOwnerScope {
  fileId: string;
}

export interface DeleteFileInput extends FileTargetInput {
  expectedUploadedBy?: string;
}

export interface FileLimits {
  maxSizeBytes: number;
  maxFilesPerOwner: number;
  allowedMimeTypes: string[];
  inlineMimeTypes: string[];
}

export interface FileDownloadUrlInput extends FileTargetInput {
  disposition: FileDisposition;
}

export interface FileDownloadUrl {
  url: string;
  expiresAt: string;
}

/** Port for delegating object storage metadata and presigned URLs to w-file-management. */
export interface FileStoragePort {
  prepareUpload(input: PrepareFileUploadInput): Promise<PreparedFileUpload>;
  confirmUpload(input: FileTargetInput): Promise<FileView>;
  list(input: FileOwnerScope): Promise<FileView[]>;
  limits(): Promise<FileLimits>;
  downloadUrl(input: FileDownloadUrlInput): Promise<FileDownloadUrl>;
  delete(input: DeleteFileInput): Promise<null>;
}
