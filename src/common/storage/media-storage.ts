export interface MediaUploadResult {
  key: string;
  url: string;
  provider: 'local' | 's3' | 'cloudinary';
}

export interface MediaStorageAdapter {
  upload(filename: string, buffer: Buffer, mimeType: string): Promise<MediaUploadResult>;
  delete(key: string): Promise<void>;
}

export class LocalMediaStorageAdapter implements MediaStorageAdapter {
  constructor(private readonly baseUrl = '/uploads') {}

  async upload(filename: string): Promise<MediaUploadResult> {
    const safeKey = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    return {
      key: safeKey,
      url: `${this.baseUrl}/${safeKey}`,
      provider: 'local',
    };
  }

  async delete(_key: string): Promise<void> {
    // Local file cleanup hook
  }
}
