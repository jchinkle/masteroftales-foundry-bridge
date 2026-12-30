import { DOOR_STATE } from "../commands/sceneWalls.js";
import { safeId, moduleFlags } from "../commands/sceneShared.js";
import { drawnLine } from "../finds/parts.js";
import { secretDoorKey } from "../protocol/keys.js";
import type { Envelope, SecretDoorOpenedPayload } from "../protocol/types.js";
import { PROTOCOL_VERSION } from "../protocol/version.js";
import type { DocumentCaptureDeps, DocumentContext } from "./documents.js";
import { docUuid, documentTimestamp, plainRecord } from "./documents.js";
import { ORIGIN_MOT } from "./loopGuard.js";

/**
 * Secret doors: `secretDoor.opened`, a GM-only line in the session log.
 *
 * The one capture that wants documents this module wrote itself: only a door that came
 * with a map from Master of Tales is a door it can name. That it is ours says nothing
 * about who opened it, which is what the loop guard is for elsewhere.
 */
export function buildSecretDoorOpened(
  wall: FoundryDocument | null | undefined,
  change: unknown,
  context: DocumentContext,
): Envelope<SecretDoorOpenedPayload> | null {
  if (plainRecord(change)?.ds !== DOOR_STATE.OPEN) return null;

  const flags = moduleFlags(wall as { flags?: Record<string, unknown> | null } | null | undefined);
  if (flags?.origin !== ORIGIN_MOT || flags.kind !== "secret") return null;

  const uuid = docUuid(wall);
  const mapId = safeId(flags.mapId);
  // Not worked out from where the wall stands: a GM may have moved it.
  const door = drawnLine({ flags: wall?.flags as Record<string, unknown> });
  if (!uuid || mapId === null || door === null) return null;

  return {
    v: PROTOCOL_VERSION,
    type: "secretDoor.opened",
    id: secretDoorKey(uuid),
    ts: documentTimestamp(wall, context),
    payload: { mapId, door },
  };
}

export function registerDoorCapture(deps: DocumentCaptureDeps, isGM: (userId: string) => boolean): number[] {
  return [
    deps.hooks.on("updateWall", (wall: FoundryDocument, change: unknown, _options: unknown, userId: unknown) => {
      if (!deps.isActive()) return;
      // As in `createDoorHandler`: only a GM opens these.
      if (typeof userId !== "string" || !isGM(userId)) return;
      const envelope = buildSecretDoorOpened(wall, change, deps.context());
      if (envelope) deps.emit(envelope);
    }),
  ];
}
