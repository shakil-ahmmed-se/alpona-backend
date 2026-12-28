import { randomUUID } from 'crypto';
import { mkdir, writeFile, unlink } from 'fs/promises';
import { resolve, basename } from 'path';

export interface MediaUploadResult {
  key: string;
  url: string;
  provider: 'local' | 's3' | 'cloudinary';
}
export interface MediaStorageAdapter {
  upload(
    filename: string,
    buffer: Buffer,
    mimeType: string,
  ): Promise<MediaUploadResult>;
  delete(key: string): Promise<void>;
}
export const mediaDirectory = () =>
  resolve(process.env.MEDIA_DIRECTORY || 'uploads');
export class LocalMediaStorageAdapter implements MediaStorageAdapter {
  async upload(filename: string, buffer: Buffer): Promise<MediaUploadResult> {
    const key = randomUUID() + filename;
    await mkdir(mediaDirectory(), { recursive: true });
    await writeFile(resolve(mediaDirectory(), key), buffer, { flag: 'wx' });
    return { key, url: '/uploads/' + key, provider: 'local' };
  }
  async delete(key: string): Promise<void> {
    if (basename(key) !== key) throw new Error('Invalid media key');
    await unlink(resolve(mediaDirectory(), key));
  }
}
