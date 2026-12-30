import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const PINNED_VERSION = "6.7.24";
const MARKER = "BOBLOST_RETRY_GUARD_V1";

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) {
    throw new Error("Baileys retry guard: upstream source changed; review the patch before deployment.");
  }
  return source.replace(before, after);
}

/** Protect only the two known asynchronous receive/retry failure paths.
 * Avoid a process-wide uncaughtException/unhandledRejection handler. */
export function patchBaileysReceiveSource(source) {
  if (source.includes(MARKER)) {
    if (!source.includes("boblost: placeholder resend failed") || !source.includes("boblost: retry task failed")) {
      throw new Error("Incomplete Baileys retry guard.");
    }
    return source;
  }
  let updated = replaceOnce(source,
    `        return sendPeerDataOperationMessage(pdoMessage);
    };
    const handleCall = async (node) => {`,
    `        // BOBLOST_RETRY_GUARD_V1: a rejected phone resend must not abort the direct retry receipt.
        try {
            return await sendPeerDataOperationMessage(pdoMessage);
        }
        catch (error) {
            logger.error({ errorName: error?.name, protocolCode: typeof error?.data === 'number' ? error.data : undefined }, 'boblost: placeholder resend failed; continuing');
            return undefined;
        }
    };
    const handleCall = async (node) => {`);
  updated = replaceOnce(updated,
    `                                logger.debug({ node }, 'connection closed, ignoring retry req');
                            }
                        });
                    }`,
    `                                logger.debug({ node }, 'connection closed, ignoring retry req');
                            }
                        }).catch(error => {
                            // This mutex is deliberately detached from message processing.
                            logger.error({ errorName: error?.name, protocolCode: typeof error?.data === 'number' ? error.data : undefined }, 'boblost: retry task failed; keeping receiver running');
                        });
                    }`);
  return updated;
}

export async function patchInstalledBaileys() {
  const packageDir = path.resolve(path.dirname(require.resolve("@whiskeysockets/baileys")), "..");
  const manifest = JSON.parse(await readFile(path.join(packageDir, "package.json"), "utf8"));
  if (manifest.version !== PINNED_VERSION) throw new Error("Baileys version changed; review retry guard before building.");
  const target = path.join(packageDir, "lib", "Socket", "messages-recv.js");
  const original = await readFile(target, "utf8");
  const updated = patchBaileysReceiveSource(original);
  if (updated !== original) await writeFile(target, updated, "utf8");
  console.info("Baileys 6.7.24 retry guard verified.");
}
