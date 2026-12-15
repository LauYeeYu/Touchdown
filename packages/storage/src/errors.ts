// Errors every backend reports the same way, so the app and the CLI answer them the same whatever the storage is (S7).

import { SCHEMA_VERSION } from "@touchdown/core";
import { t } from "@touchdown/i18n";

/**
 * The storage refused a write for lack of space (docs/25-photos.md, "Full storage"): Google Drive's 403
 * `storageQuotaExceeded`, a local directory's full disk. Nothing is lost: what was not written is sent again later.
 */
export class StorageFull extends Error {
  constructor(message = t("storage.full")) {
    super(message);
    this.name = "StorageFull";
  }
}

/**
 * A newer version of the app has changed the log since this one opened it: a file is at a newer schema version. Sync
 * stops until this app is updated, and never writes over the file.
 */
export class SchemaTooNewError extends Error {
  constructor(readonly stored: number) {
    super(t("storage.schemaTooNew", { stored, supported: SCHEMA_VERSION }));
  }
}
