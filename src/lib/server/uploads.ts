import { error } from '@sveltejs/kit';
import { newId } from './ids';
import { putObject } from './storage';

// No MIME whitelist: any file type can be stored. Safety comes from the
// serving side (api/.../attachments/[attachmentId]/raw), which only ever
// renders a small known-safe set of types inline and forces everything
// else (notably HTML/SVG, which could carry a <script>) to download — so an
// uploaded file is never executed in our origin's browser context.
const EXT: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/avif': 'avif',
	'application/pdf': 'pdf',
	'text/plain': 'txt',
	'text/csv': 'csv',
	'text/markdown': 'md',
	'application/msword': 'doc',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
	'application/vnd.ms-excel': 'xls',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
	'application/vnd.ms-powerpoint': 'ppt',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
	'application/zip': 'zip',
	'video/mp4': 'mp4',
	'video/quicktime': 'mov',
	'video/webm': 'webm',
	'video/x-msvideo': 'avi'
};

export interface StoredUpload {
	id: string;
	key: string;
	name: string;
	mime: string;
	size: number;
}

/** Throws a 413 if the file is over the size limit for its type (videos get a larger one). */
export function checkUploadSize(file: File) {
	const mime = file.type || 'application/octet-stream';
	const maxMb = mime.startsWith('video/')
		? Number(process.env.UPLOAD_MAX_VIDEO_MB ?? 200)
		: Number(process.env.UPLOAD_MAX_MB ?? 10);
	if (file.size > maxMb * 1024 * 1024) throw error(413, `Files must be under ${maxMb}MB`);
}

/** Validate and store a file for a task; the caller records the attachments row. */
export async function storeUpload(file: File, projectId: string, todoId: string): Promise<StoredUpload> {
	checkUploadSize(file);
	const mime = file.type || 'application/octet-stream';
	const id = newId();
	const safeName =
		(file.name || 'file')
			.replace(/[^a-zA-Z0-9._-]/g, '_')
			.replace(/_+/g, '_')
			.slice(0, 80) || `file.${EXT[mime] ?? 'bin'}`;
	const key = `attachments/${projectId}/${todoId}/${id}-${safeName}`;
	await putObject(key, new Uint8Array(await file.arrayBuffer()), mime);
	return { id, key, name: file.name || safeName, mime, size: file.size };
}
