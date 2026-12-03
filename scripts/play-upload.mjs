#!/usr/bin/env node
// scripts/play-upload.mjs — carica un AAB su Google Play (Produzione) con l'API ufficiale.
//
// Usa la chiave del service account in ./google-play-service-account.json (SEGRETA: è in .gitignore,
// non va mai letta, stampata o committata). Il service account deve avere i permessi sull'app in
// Play Console → Utenti e autorizzazioni.
//
// Esempi:
//   node scripts/play-upload.mjs --verifica
//       sola lettura: controlla permessi e mostra le release di Produzione, non modifica nulla
//   node scripts/play-upload.mjs --aab ../builds/energyiq-main-xxxxxx-release.aab --note-file note.txt
//       carica l'AAB e prepara la release al 100% con le note: le modifiche restano in
//       "Panoramica della pubblicazione → Modifiche non ancora inviate per la revisione" (invio manuale)
//   ... --invia
//       come sopra ma invia SUBITO in revisione (usare solo dopo l'ok del proprietario)
//
// Opzioni: --track production|beta|alpha|internal (default production), --note "testo" in alternativa
// a --note-file, --percentuale 100 (rollout; sotto 100 la release è graduale).

import { readFileSync, existsSync } from "node:fs";
import { createReadStream } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { androidpublisher, auth as gauth } from "@googleapis/androidpublisher";

const PACKAGE = "com.energyiq.app";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KEY_FILE = resolve(ROOT, "google-play-service-account.json");
const LIMITE_NOTE = 500; // Play accetta max 500 caratteri di note per lingua

function argomenti(argv) {
  const out = { track: "production", percentuale: 100 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--verifica") out.verifica = true;
    else if (a === "--invia") out.invia = true;
    else if (a === "--aab") out.aab = argv[++i];
    else if (a === "--note") out.note = argv[++i];
    else if (a === "--note-file") out.noteFile = argv[++i];
    else if (a === "--track") out.track = argv[++i];
    else if (a === "--percentuale") out.percentuale = Number(argv[++i]);
    else throw new Error(`Opzione sconosciuta: ${a}`);
  }
  return out;
}

function esci(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

async function main() {
  const opt = argomenti(process.argv.slice(2));
  if (!existsSync(KEY_FILE)) esci(`Manca la chiave del service account: ${KEY_FILE}`);

  const auth = new gauth.GoogleAuth({ keyFile: KEY_FILE, scopes: ["https://www.googleapis.com/auth/androidpublisher"] });
  const play = androidpublisher({ version: "v3", auth });

  // ── Sola lettura: permessi e stato del canale ──────────────────────────────────
  if (opt.verifica) {
    const { data: edit } = await play.edits.insert({ packageName: PACKAGE });
    try {
      const { data } = await play.edits.tracks.get({ packageName: PACKAGE, editId: edit.id, track: opt.track });
      console.log(`✔ Accesso all'app ${PACKAGE} riuscito. Canale "${opt.track}":`);
      for (const r of data.releases ?? []) {
        console.log(`  - ${r.name ?? "(senza nome)"} | stato: ${r.status} | versionCode: ${(r.versionCodes ?? []).join(", ")}` +
          (r.userFraction ? ` | rollout ${Math.round(r.userFraction * 100)}%` : ""));
      }
    } finally {
      await play.edits.delete({ packageName: PACKAGE, editId: edit.id }); // nessuna modifica salvata
    }
    return;
  }

  // ── Caricamento ────────────────────────────────────────────────────────────────
  if (!opt.aab) esci("Indica il file con --aab <percorso.aab> (oppure usa --verifica)");
  const aab = resolve(process.cwd(), opt.aab);
  if (!existsSync(aab)) esci(`File AAB non trovato: ${aab}`);
  const note = (opt.noteFile ? readFileSync(resolve(process.cwd(), opt.noteFile), "utf8") : opt.note ?? "").trim();
  if (!note) esci("Servono le note di rilascio: --note \"...\" oppure --note-file file.txt");
  if (note.length > LIMITE_NOTE) esci(`Note troppo lunghe: ${note.length} caratteri (max ${LIMITE_NOTE} per Play)`);
  if (!(opt.percentuale > 0 && opt.percentuale <= 100)) esci("--percentuale deve essere tra 1 e 100");

  const { data: edit } = await play.edits.insert({ packageName: PACKAGE });
  try {
    console.log(`• Carico ${aab} …`);
    const { data: bundle } = await play.edits.bundles.upload({
      packageName: PACKAGE, editId: edit.id,
      media: { mimeType: "application/octet-stream", body: createReadStream(aab) },
    });
    const versionCode = String(bundle.versionCode);
    console.log(`✔ Bundle caricato: versionCode ${versionCode}`);

    const release = {
      versionCodes: [versionCode],
      status: opt.percentuale < 100 ? "inProgress" : "completed",
      releaseNotes: [{ language: "it-IT", text: note }],
      ...(opt.percentuale < 100 && { userFraction: opt.percentuale / 100 }),
    };
    await play.edits.tracks.update({
      packageName: PACKAGE, editId: edit.id, track: opt.track,
      requestBody: { track: opt.track, releases: [release] },
    });
    console.log(`✔ Release preparata sul canale "${opt.track}" (${opt.percentuale}%) con ${note.length} caratteri di note`);

    await play.edits.commit({
      packageName: PACKAGE, editId: edit.id,
      ...(opt.invia ? {} : { changesNotSentForReview: true }),
    });
    console.log(opt.invia
      ? "✔ Inviata in revisione su Google Play."
      : "✔ Salvata. Non ancora inviata: Play Console → Panoramica della pubblicazione → \"Invia per la revisione\" (oppure rilancia con --invia).");
  } catch (e) {
    await play.edits.delete({ packageName: PACKAGE, editId: edit.id }).catch(() => {});
    throw e;
  }
}

main().catch((e) => {
  const msg = e?.errors?.[0]?.message || e?.response?.data?.error?.message || e.message;
  esci(`Errore Google Play API: ${msg}`);
});
