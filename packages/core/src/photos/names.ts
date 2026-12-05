// The names of a photo's files in the storage's photos/ directory (docs/25, "Storage"). No other dependencies, so the
// share module (core share.ts) and the server can use them.

/** The long edge of each copy Touchdown keeps beside the export (docs/25, "Storage"). */
export const PHOTO_SIZES = { display: 2048, thumb: 480 } as const;
export type PhotoSize = "original" | keyof typeof PHOTO_SIZES;

/** A file's name in photos/: the export itself, or one of its copies. */
export function photoFileName(file: string, size: PhotoSize): string {
  return size === "original" ? `${file}.jpg` : `${file}-${PHOTO_SIZES[size]}.jpg`;
}

/** Every file a photo has in photos/. */
export function photoFileNames(file: string): string[] {
  return [photoFileName(file, "original"), photoFileName(file, "display"), photoFileName(file, "thumb")];
}

/** A photo's name from the export's content: the start of its SHA-256, so the same export always gets the same name. */
export async function photoName(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return [...digest.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A name as photoName makes it, so a share link or a request never reaches another file. */
export const PHOTO_NAME_RE = /^[0-9a-f]{32}$/;
/** A file name in photos/, as photoFileName makes it. */
export const PHOTO_FILE_RE = /^([0-9a-f]{32})(?:-(2048|480))?\.jpg$/;
