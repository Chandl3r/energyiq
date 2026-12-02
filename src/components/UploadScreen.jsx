// src/components/UploadScreen.jsx
import { useState, useRef } from "react";
import { Camera, FileText, CheckCircle, AlertCircle, Loader2, Save, RotateCcw } from "lucide-react";
import { supabase } from "../lib/supabase";
import { suppressNextAd } from "../lib/ads";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const C = {
  bg:"#080808", surface:"#111111", surface2:"#181818",
  border:"#1e1e1e", border2:"#252525",
  amber:"#f59e0b", amberDim:"#f59e0b20", amberMid:"#f59e0b40",
  sky:"#38bdf8", skyDim:"#38bdf820",
  green:"#22c55e", greenDim:"#22c55e18",
  red:"#ef4444", redDim:"#ef444415",
  text:"#ffffff", textMid:"#9ca3af", textDim:"#4b5563",
};

function extractPrezzoFromText(raw) {
  const patterns = [
    /Prezzo\s+Fisso\s*(?:\([^)]*\))?\s*=\s*([\d]+[,.][\d]+)\s*€\s*\/\s*(?:kWh|Smc)/i,
    /Prezzo\s+Energia\s*(?:Fisso\s*)?(?:\([^)]*\))?\s*=\s*([\d]+[,.][\d]+)\s*€\s*\/\s*(?:kWh|Smc)/i,
    // Ignora la formula "+ CDISPD" e prende il valore reale della tariffa
    /Corrispettivo\s+per\s+il\s+consumo(?!\s*\+)(?:[\s\S]{0,80}?)(0[,.][\d]{4,6})/i,
    // Formato ARERA standard ("Scontrino dell'energia", tutti i fornitori): "di cui spesa per la vendita di energia elettrica [18,34 €] 0,102458 €/kWh"
    /spesa\s+per\s+la\s+vendita\s+di\s+(?:energia\s+elettrica|gas(?:\s+naturale)?)\s*\**\s*(?:[\d.]+,\d{2}\s*€\s*)?(\d[,.]\d{3,6})\s*€\s*\/\s*(?:kWh|Smc)/i,
    /=\s*(0[,.][\d]{4,6})\s*€\s*\/\s*kWh/,
    /=\s*(0[,.][\d]{4,6})\s*€\s*\/\s*Smc/,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) {
      const val = parseFloat(m[1].replace(",", "."));
      if (val > 0.01 && val < 5) return val;
    }
  }
  return null;
}

// Storico consumi disegnato come grafico/tabella (es. Eni Plenitude): nel testo i numeri sono in ordine
// sparso e senza i mesi. Si ricostruisce dalle coordinate: righe = fasce (F1/F2/F3), colonne = mesi,
// l'ultima colonna è il mese di fine periodo. Restituisce le somme per colonna (null = "N.D.") o null.
function extractStoricoGrafico(pages) {
  const isVal = (s) => /^N\.?D\.?$/i.test(s) || /^\d{1,5}(?:[.,]\d+)?$/.test(s);
  for (const items of pages) {
    const i0 = items.findIndex(it => /storico\s+(dei\s+)?consumi/i.test(it.s));
    if (i0 < 0) continue;
    const top = items[i0].y;
    // valori sotto il titolo, entro ~220pt, fino alla prima riga di testo "lunga" che chiude il blocco
    const vals = items.filter(it => it.y < top && it.y > top - 220 && isVal(it.s));
    const rows = [];
    for (const it of vals) {
      let r = rows.find(r => Math.abs(r.y - it.y) <= 3);
      if (!r) rows.push(r = { y: it.y, cells: [] });
      r.cells.push(it);
    }
    const dataRows = rows.filter(r => r.cells.length >= 6);
    if (!dataRows.length) continue;
    const xs = [];
    for (const r of dataRows) for (const c of r.cells) if (!xs.some(x => Math.abs(x - c.x) <= 6)) xs.push(c.x);
    xs.sort((a, b) => a - b);
    const cols = xs.map(x => {
      let tot = null;
      for (const r of dataRows) {
        const c = r.cells.find(c => Math.abs(c.x - x) <= 6);
        if (c && !/N\.?D/i.test(c.s)) tot = (tot ?? 0) + parseFloat(c.s.replace(",", "."));
      }
      return tot;
    });
    if (cols.filter(v => v !== null).length >= 2) return cols;
  }
  return null;
}

// Assegna i mesi alle colonne (ultima = mese di periodo_fine) e accetta lo storico solo se i mesi del periodo
// fatturato sommano al consumo della bolletta (±10%): così un grafico letto male non entra mai nei dati.
function storicoDaColonne(cols, periodoInizio, periodoFine, consumo) {
  if (!cols || !periodoFine || !consumo) return null;
  const [fy, fm] = periodoFine.split("-").map(Number);
  if (!fy || !fm) return null;
  const out = cols.map((v, i) => {
    const back = cols.length - 1 - i;
    const d = new Date(Date.UTC(fy, fm - 1 - back, 1));
    return { mese: d.toISOString().slice(0, 7), consumo: v };
  }).filter(r => r.consumo !== null);
  const ini = (periodoInizio || periodoFine).slice(0, 7), fin = periodoFine.slice(0, 7);
  const nelPeriodo = out.filter(r => r.mese >= ini && r.mese <= fin).reduce((a, r) => a + r.consumo, 0);
  if (!nelPeriodo || Math.abs(nelPeriodo - consumo) > Math.max(3, consumo * 0.1)) return null;
  return out;
}

// Date italiane "06.11.2026" / "06/11/2026" / "6-11-26" / "19 Gennaio 2026" -> "2026-11-06"
const MESI_IT = ["gennaio","febbraio","marzo","aprile","maggio","giugno","luglio","agosto","settembre","ottobre","novembre","dicembre"];
const DATA_RE = "\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4}|\\d{1,2}\\s+(?:" + MESI_IT.join("|") + ")\\s+\\d{4}";
function dataIso(s) {
  const w = String(s ?? "").match(/(\d{1,2})\s+([a-zà]+)\s+(\d{4})/i);
  if (w && MESI_IT.includes(w[2].toLowerCase())) {
    return `${w[3]}-${String(MESI_IT.indexOf(w[2].toLowerCase()) + 1).padStart(2, "0")}-${String(+w[1]).padStart(2, "0")}`;
  }
  const m = String(s ?? "").match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!m) return null;
  const y = m[3].length === 2 ? "20" + m[3] : m[3];
  const mm = +m[2], dd = +m[1];
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  return `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

// Campi che si trovano in modo affidabile con le regex su TUTTO il PDF (anche a pagina 4, es. Hera):
// servono come rete di sicurezza se l'AI non li restituisce.
function extractCampiBase(raw) {
  const out = {};
  const pod = raw.match(/\bIT\d{3}E\d{8}\b/);
  const pdr = raw.match(/\bPDR\b[^\d]{0,40}(\d{14})\b/i) || raw.match(/punto\s+di\s+riconsegna[^\d]{0,40}(\d{14})\b/i);
  if (pod) out.pod_pdr = pod[0];
  else if (pdr) out.pod_pdr = pdr[1];
  const em = raw.match(new RegExp("data\\s+(?:di\\s+)?emissione[^\\d]{0,30}(" + DATA_RE + ")", "i"))
          || raw.match(new RegExp("ai\\s+fini\\s+fiscali\\s+del\\s+(" + DATA_RE + ")", "i")); // A2A
  if (em) out.data_emissione = dataIso(em[1]);
  const per = raw.match(new RegExp("periodo[^\\d]{0,60}?(" + DATA_RE + ")\\s*(?:al|-|–)\\s*(" + DATA_RE + ")", "i"));
  if (per) { out.periodo_inizio = dataIso(per[1]); out.periodo_fine = dataIso(per[2]); }
  return out;
}

// Storico come "Consumo medio giornaliero" (es. Hera): N valori (Smc o kWh al giorno) seguiti da N coppie di date
// "07.11.25 30.11.25 01.12.25 31.12.25 ...". Consumo del mese = media × giorni del periodo. Restituisce [{mese, consumo}].
function extractStoricoMedioGiornaliero(raw) {
  const t = raw.replace(/\s+/g, " ");
  const i = t.search(/consumo\s+medio\s+giornaliero/i);
  if (i < 0) return null;
  const blocco = t.slice(i, i + 1500);
  const date = [...blocco.matchAll(/\b(\d{2})\.(\d{2})\.(\d{2,4})\b/g)].map(m => dataIso(m[0]));
  const primaData = blocco.search(/\b\d{2}\.\d{2}\.\d{2,4}\b/);
  if (primaData < 0) return null;
  const valori = [...blocco.slice(0, primaData).matchAll(/\b(\d{1,3},\d{1,3})\b/g)].map(m => parseFloat(m[1].replace(",", ".")));
  const n = valori.length;
  if (n < 2 || date.length < 2 * n) return null;
  const out = [];
  for (let k = 0; k < n; k++) {
    const da = date[2 * k], a = date[2 * k + 1];
    if (!da || !a) return null;
    const giorni = Math.round((Date.parse(a) - Date.parse(da)) / 86400000) + 1;
    if (!(giorni > 0 && giorni < 70)) return null;
    out.push({ mese: a.slice(0, 7), consumo: Math.round(valori[k] * giorni * 10) / 10 });
  }
  return out;
}

async function extractPdfText(file) {
  const arrayBuffer = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });

  const typedarray = new Uint8Array(arrayBuffer);
  const pdf = await pdfjsLib.getDocument({ data: typedarray }).promise;
  let text = "";
  const pagesItems = [];
  const pagesText = [];
  
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    if (content && content.items) {
      const t = content.items.map(item => item.str || "").join(" ") + "\n";
      text += t;
      pagesText.push(t);
      pagesItems.push(content.items
        .filter(it => it.str && it.str.trim() && it.transform)
        .map(it => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5] })));
    }
  }
  
  const raw = text.trim();
  const prezzoOverride = extractPrezzoFromText(raw);
  let storicoColonne = null;
  try { storicoColonne = extractStoricoGrafico(pagesItems); } catch { storicoColonne = null; }

  const campiBase = extractCampiBase(raw);
  let storicoGiornaliero = null;
  try { storicoGiornaliero = extractStoricoMedioGiornaliero(raw); } catch { storicoGiornaliero = null; }

  // Testo per l'AI (02/12/2026). Groq gratuito ha ~7-8k token/minuto per modello: si manda solo ciò che serve.
  // 1) testo ripulito da puntini di riempimento e spazi doppi (es. Hera ne ha migliaia);
  // 2) se è corto si manda tutto; altrimenti INVIO MIRATO: inizio bolletta + finestre attorno ai punti chiave,
  //    trovati in qualunque pagina (vale per ogni fornitore, senza riconoscerlo);
  // 3) se mancano i punti chiave (formato sconosciuto) si ripiega sulle prime 5 pagine (max 15.000 car.).
  const pulisci = (t) => t.replace(/[._·…]{4,}/g, " ").replace(/\s+/g, " ").trim();
  const tutto = pulisci(raw);
  const ANCORE = [
    { re: /data\s+(?:di\s+)?emissione|ai\s+fini\s+fiscali\s+del/i, prima: 150, dopo: 900 },
    { re: /periodo\s+(?:di\s+|oggetto\s+di\s+)?fatturazione|\bPERIODO\s+dal\b/i, prima: 150, dopo: 900 },
    { re: /\bPOD\b|\bPDR\b|punto\s+di\s+(?:prelievo|riconsegna)/i, prima: 200, dopo: 700 },
    { re: /totale\s+da\s+pagare/i, prima: 150, dopo: 400 },
    { re: /scontrino\s+dell.energia|quota\s+per\s+consumi/i, prima: 100, dopo: 1500 },
    { re: /box\s+dell.offerta|caratteristiche\s+della\s+(?:mia\s+)?offerta|prezzo\s+fisso|corrispettivo\s+per\s+il\s+consumo/i, prima: 100, dopo: 1500 },
    { re: /consumo\s+annuo/i, prima: 100, dopo: 300 },
    { re: /scadenza\s+(?:delle\s+)?condizioni/i, prima: 100, dopo: 300 },
    { re: /informazioni\s+storiche|storico\s+(?:dei\s+)?consumi|andamento\s+(?:dei\s+)?consumi|consumo\s+mensile|mesi\s+precedenti/i, prima: 150, dopo: 2500 },
  ];
  let testoLLM;
  if (tutto.length <= 8000) {
    testoLLM = tutto;
  } else {
    const finestre = [[0, 2500]];
    let trovate = 0;
    for (const a of ANCORE) {
      const m = tutto.search(a.re);
      if (m >= 0) { trovate++; finestre.push([Math.max(0, m - a.prima), Math.min(tutto.length, m + a.dopo)]); }
    }
    const haCodice = /\bIT\d{3}E\d{8}\b|\b\d{14}\b/.test(tutto);
    if (trovate >= 5 && haCodice) {
      finestre.sort((a, b) => a[0] - b[0]);
      const unite = [];
      for (const f of finestre) {
        const u = unite[unite.length - 1];
        if (u && f[0] <= u[1] + 50) u[1] = Math.max(u[1], f[1]); else unite.push([...f]);
      }
      testoLLM = unite.map(([a, b]) => tutto.slice(a, b)).join("\n[...]\n").slice(0, 10000);
    } else {
      const prime = pulisci(pagesText.slice(0, 5).join("\n")).slice(0, 12000);
      const idxStorico = tutto.toLowerCase().search(/storico|informazioni storiche|andamento consumi|consumo mensile|mesi precedenti/);
      const storico = idxStorico >= 0 ? tutto.slice(Math.max(0, idxStorico - 150), idxStorico + 2500) : "";
      testoLLM = (storico && !prime.includes(storico.slice(0, 80))) ? (prime + "\n[...]\n" + storico).slice(0, 15000) : prime;
    }
  }

  return { testoLLM, prezzoOverride, storicoColonne, campiBase, storicoGiornaliero };
}

// Compressione potenziata per evitare timeout con file multipli
function compressAndEncodeImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        const canvas = document.createElement("canvas");
        // Ridotto a 1000px per snellire ulteriormente i dati e azzerare i tempi morti
        const MAX_WIDTH = 1000;
        const MAX_HEIGHT = 1000;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_WIDTH) { height *= MAX_WIDTH / width; width = MAX_WIDTH; }
        } else {
          if (height > MAX_HEIGHT) { width *= MAX_HEIGHT / height; height = MAX_HEIGHT; }
        }
        
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        
        // Qualità ridotta al 60% per file leggerissimi
        const dataUrl = canvas.toDataURL("image/jpeg", 0.60);
        resolve(dataUrl.split(",")[1]);
      };
      img.onerror = reject;
    };
    reader.onerror = reject;
  });
}

export default function UploadScreen({ user, onBollettaSaved }) {
  const [fase,       setFase]       = useState("idle");
  const [errore,     setErrore]     = useState(null);
  const [datiEstrat, setDatiEstrat] = useState(null);
  const [fileName,   setFileName]   = useState(null);
  const fileRef = useRef();
  const imgRef  = useRef();

  const reset = () => { setFase("idle"); setErrore(null); setDatiEstrat(null); setFileName(null); };

  const parseFiles = async (files) => {
    if (!files || files.length === 0) return;
    setFileName(files.length === 1 ? files[0].name : `${files.length} foto selezionate`);
    setFase("parsing");
    setErrore(null);
    try {
      const firstFile = files[0];
      const isPdf = firstFile.type === "application/pdf" || firstFile.name?.endsWith(".pdf");
      let payload;
      let storicoColonne = null;
      let campiBase = {};
      let storicoGiornaliero = null;

      if (isPdf) {
        const { testoLLM, prezzoOverride, storicoColonne: sc, campiBase: cb, storicoGiornaliero: sg } = await extractPdfText(firstFile);
        storicoColonne = sc;
        storicoGiornaliero = sg;
        campiBase = cb || {};
        if (!testoLLM || testoLLM.length < 50) throw new Error("PDF senza testo selezionabile.");
        payload = { type: "text", text: testoLLM, ...(prezzoOverride !== null && { prezzo_override: prezzoOverride }) };
      } else {
        const imagesData = [];
        for (const file of files) {
          const b64 = await compressAndEncodeImage(file);
          imagesData.push({ mimeType: "image/jpeg", data: b64 });
        }
        payload = { type: "images", images: imagesData };
      }

      const res = await fetch("https://energyiq-omega.vercel.app/api/parse-bill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      
      let json;
      try { json = await res.json(); } catch { throw new Error("Il server ha impiegato troppo tempo a rispondere. Prova a caricare meno foto alla volta."); }
      
      if (!res.ok) throw new Error(json.detail ?? json.error ?? `HTTP ${res.status}`);

      const dati = json.data;
      // Rete di sicurezza: campi trovati con le regex sull'intero PDF ma non restituiti (o malformati) dall'AI
      for (const k of ["pod_pdr", "data_emissione", "periodo_inizio", "periodo_fine"]) {
        const v = dati?.[k];
        const vuoto = v === null || v === undefined || v === "" || v === "null";
        if (campiBase[k] && (vuoto || (k === "pod_pdr" && !/^(IT\d{3}E\d{8}|\d{14})$/.test(String(v).replace(/\s/g, ""))))) dati[k] = campiBase[k];
      }
      // Storico non letto dall'AI ma presente come grafico nel PDF: usa quello ricostruito (se coerente)
      // Storico ricostruito dal grafico del PDF: si usa se l'AI non ne ha trovato uno o ne ha trovato uno più corto
      // (es. Plenitude: l'AI vede solo i 2 mesi della bolletta, il grafico ne ha 8). Solo se coerente col consumo.
      if (storicoColonne) {
        const num = (v) => typeof v === "number" ? v : parseFloat(String(v ?? "").replace(",", "."));
        const ric = storicoDaColonne(storicoColonne, dati.periodo_inizio, dati.periodo_fine, num(dati.consumo_fatturato));
        const lunghezzaAI = Array.isArray(dati?.storico_mensile) ? dati.storico_mensile.length : 0;
        if (ric && ric.length > lunghezzaAI) dati.storico_mensile = ric;
      }
      // Storico "consumo medio giornaliero" (Hera): calcolato in modo esatto, più affidabile dell'AI.
      // Si usa se l'ultimo mese è quello di fine periodo e torna col consumo fatturato (±20%: la media è arrotondata).
      if (storicoGiornaliero && dati?.periodo_fine) {
        const num = (v) => typeof v === "number" ? v : parseFloat(String(v ?? "").replace(",", "."));
        const ultimo = storicoGiornaliero[storicoGiornaliero.length - 1];
        const cons = num(dati.consumo_fatturato);
        if (ultimo.mese === String(dati.periodo_fine).slice(0, 7) && cons > 0 && Math.abs(ultimo.consumo - cons) <= Math.max(2, cons * 0.2)) {
          dati.storico_mensile = storicoGiornaliero;
        }
      }
      setDatiEstrat(dati);
      setFase("review");
    } catch (err) {
      setErrore(err.message);
      setFase("error");
    }
  };

  const salva = async () => {
    if (!datiEstrat || !user || !datiEstrat.pod_pdr) return;
    setFase("saving");
    setErrore(null);
    try {
      const mesi = { gennaio:1, febbraio:2, marzo:3, aprile:4, maggio:5, giugno:6,
                     luglio:7, agosto:8, settembre:9, ottobre:10, novembre:11, dicembre:12 };
      const normalizzaData = (s) => {
        if (!s || /^\d{4}-\d{2}-\d{2}$/.test(s)) return s || null;
        const m = s.match(/(\d{1,2})\s+(\w+)\s+(\d{4})/i);
        if (m) {
          const mese = mesi[m[2].toLowerCase()];
          if (mese) return `${m[3]}-${String(mese).padStart(2,"0")}-${String(m[1]).padStart(2,"0")}`;
        }
        return dataIso(s); // 06.11.2026, 06/11/2026, 6-11-26
      };
      const normalizzaNumero = (v) => {
        if (v === null || v === undefined) return null;
        if (typeof v === "number") return v;
        const s = String(v).replace(",", "."); 
        const m = s.match(/[\d.]+/);
        return m ? parseFloat(m[0]) : null;
      };
      const d = {
        ...datiEstrat,
        data_emissione:        normalizzaData(datiEstrat.data_emissione),
        periodo_inizio:        normalizzaData(datiEstrat.periodo_inizio),
        periodo_fine:          normalizzaData(datiEstrat.periodo_fine),
        data_scadenza_offerta: normalizzaData(datiEstrat.data_scadenza_offerta),
        consumo_fatturato:     normalizzaNumero(datiEstrat.consumo_fatturato),
        totale_pagare:         normalizzaNumero(datiEstrat.totale_pagare),
        prezzo_materia_prima:  normalizzaNumero(datiEstrat.prezzo_materia_prima),
      };
      // data_emissione è obbligatoria nel database: se manca si usa la fine del periodo (o oggi)
      if (!d.data_emissione) d.data_emissione = d.periodo_fine ?? new Date().toISOString().slice(0, 10);
      if (!d.periodo_inizio || !d.periodo_fine) throw new Error("Non riesco a leggere il periodo di fatturazione di questa bolletta. Riprova o carica un'altra bolletta.");
      if (d.consumo_fatturato === null || d.totale_pagare === null) throw new Error("Non riesco a leggere consumo o totale di questa bolletta. Riprova o carica un'altra bolletta.");
      const podPdr = d.pod_pdr;

      const { data: esistente, error: errQ } = await supabase
        .from("forniture").select("id").eq("utente_id", user.id).eq("pod_pdr", podPdr).maybeSingle();
      if (errQ) throw new Error(`Errore ricerca fornitura: ${errQ.message}`);

      let fornituraId;
      if (esistente) {
        fornituraId = esistente.id;
        if (d.intestatario) await supabase.from("forniture").update({ intestatario: d.intestatario }).eq("id", fornituraId);
      } else {
        const { data: nuova, error: errF } = await supabase
          .from("forniture").insert({
            utente_id: user.id, tipo_utenza: d.tipo_utenza ?? "LUCE", pod_pdr: podPdr,
            fornitore: d.fornitore ?? "Sconosciuto", nome_offerta: d.nome_offerta,
            intestatario: d.intestatario, data_scadenza_offerta: d.data_scadenza_offerta,
          }).select("id").single();
        if (errF) throw new Error(`Errore creazione fornitura: ${errF.message}`);
        fornituraId = nuova.id;

        if (d.prezzo_materia_prima) {
          await supabase.from("tariffe").insert({
            fornitura_id: fornituraId, tipo_prezzo: d.tipo_prezzo ?? "FISSO",
            prezzo_materia_prima: d.prezzo_materia_prima,
            data_inizio: d.periodo_inizio ?? new Date().toISOString().slice(0,10),
            data_fine: d.data_scadenza_offerta,
          });
        }
      }

      const { error: errB } = await supabase.from("bollette").insert({
        fornitura_id: fornituraId, data_emissione: d.data_emissione, periodo_inizio: d.periodo_inizio,
        periodo_fine: d.periodo_fine, consumo_fatturato: d.consumo_fatturato, totale_pagare: d.totale_pagare,
        stato: "pagata", dati_estratti: d,
      });
      if (errB) throw new Error(`Errore salvataggio bolletta: ${errB.message}`);

      setFase("saved");
      onBollettaSaved?.();
    } catch (err) {
      setErrore(err.message);
      setFase("error");
    }
  };

  const hasPod = datiEstrat && datiEstrat.pod_pdr;

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:16, paddingBottom:8 }}>
      <div>
        <p style={{ color:C.textDim, fontSize:12, margin:"0 0 4px", letterSpacing:2, textTransform:"uppercase" }}>Importa</p>
        <h2 style={{ color:C.text, fontSize:24, fontWeight:800, margin:0, fontFamily:"'Sora',sans-serif" }}>Carica bolletta</h2>
      </div>

      {fase === "idle" && (
        <>
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
            <button onClick={() => { suppressNextAd(); fileRef.current?.click(); }}
              style={{ background:C.surface, border:`1.5px solid ${C.border}`, borderRadius:18, padding:"20px 16px", cursor:"pointer", display:"flex", flexDirection:"column", alignItems:"center", gap:10 }}>
              <div style={{ background:C.amberDim, borderRadius:12, padding:12 }}><FileText size={24} color={C.amber} /></div>
              <div style={{ textAlign:"center" }}>
                <p style={{ color:C.text, fontSize:13, fontWeight:700, margin:"0 0 3px" }}>Carica PDF</p>
                <p style={{ color:C.textDim, fontSize:11, margin:0 }}>Dal tuo dispositivo</p>
              </div>
            </button>
            <button onClick={() => { suppressNextAd(); imgRef.current?.click(); }}
              style={{ background:C.surface, border:`1.5px solid ${C.border}`, borderRadius:18, padding:"20px 16px", cursor:"pointer", display:"flex", flexDirection:"column", alignItems:"center", gap:10 }}>
              <div style={{ background:C.skyDim, borderRadius:12, padding:12 }}><Camera size={24} color={C.sky} /></div>
              <div style={{ textAlign:"center" }}>
                <p style={{ color:C.text, fontSize:13, fontWeight:700, margin:"0 0 3px" }}>Foto / Screenshot</p>
                <p style={{ color:C.textDim, fontSize:11, margin:0, lineHeight:1.4 }}>Seleziona anche<br/>più foto insieme</p>
              </div>
            </button>
          </div>
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:16 }}>
            <p style={{ color:C.textMid, fontSize:12, fontWeight:600, margin:"0 0 10px" }}>💡 Come funziona</p>
            {["Carica il PDF oppure le foto della bolletta","L'AI estrae automaticamente prezzi, consumi e POD/PDR","Controlla i dati e salvali con un tap"].map((t,i) => (
              <div key={i} style={{ display:"flex", alignItems:"flex-start", gap:10, marginBottom:i<2?10:0 }}>
                <div style={{ background:C.amberDim, borderRadius:"50%", width:20, height:20, display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
                  <span style={{ color:C.amber, fontSize:10, fontWeight:700 }}>{i+1}</span>
                </div>
                <p style={{ color:C.textMid, fontSize:12, margin:0, lineHeight:1.5 }}>{t}</p>
              </div>
            ))}
          </div>
        </>
      )}

      {fase === "parsing" && (
        <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:20, padding:32, display:"flex", flexDirection:"column", alignItems:"center", gap:16 }}>
          <Loader2 size={36} color={C.amber} style={{ animation:"spin 1s linear infinite" }} />
          <div style={{ textAlign:"center" }}>
            <p style={{ color:C.text, fontSize:15, fontWeight:700, margin:"0 0 6px" }}>Analisi AI in corso...</p>
            <p style={{ color:C.textDim, fontSize:12, margin:0 }}>{fileName}</p>
          </div>
          <p style={{ color:C.textDim, fontSize:11, textAlign:"center", lineHeight:1.6 }}>Può richiedere 15–30 secondi</p>
        </div>
      )}

      {fase === "review" && datiEstrat && (
        <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
          {!hasPod && (
            <div style={{ background: C.amberDim, border: `1px solid ${C.amber}40`, borderRadius: 16, padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <AlertCircle size={20} color={C.amber} />
                <p style={{ color: C.amber, fontSize: 14, fontWeight: 700, margin: 0 }}>Codice POD/PDR mancante</p>
              </div>
              <p style={{ color: C.textMid, fontSize: 12, margin: 0, lineHeight: 1.5 }}>
                L'AI ha estratto i dati correttamente, ma non è presente il codice identificativo dell'utenza. Assicurati di caricare la pagina in cui è visibile.
              </p>
            </div>
          )}

          <div style={{ background:"#0d1a0d", border:`1px solid ${C.green}33`, borderRadius:20, padding:18 }}>
            <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:14 }}>
              <CheckCircle size={18} color={C.green} />
              <p style={{ color:C.green, fontSize:13, fontWeight:700, margin:0 }}>Dati estratti</p>
            </div>
            <div style={{ marginBottom:14 }}>
              <span style={{ background: datiEstrat.tipo_utenza === "LUCE" ? C.amberDim : C.skyDim, color: datiEstrat.tipo_utenza === "LUCE" ? C.amber : C.sky, fontSize:11, fontWeight:700, borderRadius:20, padding:"4px 12px", letterSpacing:1, textTransform:"uppercase" }}>
                {datiEstrat.tipo_utenza === "LUCE" ? "⚡ Luce" : "🔥 Gas"}
              </span>
            </div>
            {[
              ["Intestatario", datiEstrat.intestatario], ["Fornitore", datiEstrat.fornitore], ["Offerta", datiEstrat.nome_offerta],
              [datiEstrat.tipo_utenza === "LUCE" ? "POD" : "PDR", datiEstrat.pod_pdr || "Mancante ❌"],
              ["Periodo", datiEstrat.periodo_inizio && datiEstrat.periodo_fine ? `${fmt(datiEstrat.periodo_inizio)} → ${fmt(datiEstrat.periodo_fine)}` : null],
              ["Consumo", datiEstrat.consumo_fatturato != null ? `${datiEstrat.consumo_fatturato} ${datiEstrat.unita_misura ?? ""}` : null],
              ["Tariffa", datiEstrat.prezzo_materia_prima != null ? `${datiEstrat.prezzo_materia_prima} €/${datiEstrat.unita_misura ?? "kWh"}` : null],
              ["Totale", datiEstrat.totale_pagare != null ? `${datiEstrat.totale_pagare} €` : null],
              ["Scadenza offerta", datiEstrat.data_scadenza_offerta ? fmt(datiEstrat.data_scadenza_offerta) : null],
            ].filter(([,v]) => v != null).map(([k,v]) => (
              <div key={k} style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:10, gap:12 }}>
                <span style={{ color:C.textDim, fontSize:12, flexShrink:0 }}>{k}</span>
                <span style={{ color: v === "Mancante ❌" ? C.amber : C.text, fontSize:12, fontWeight: v === "Mancante ❌" ? 700 : 600, textAlign:"right", fontFamily: k==="POD"||k==="PDR" ? "monospace":"inherit" }}>{v}</span>
              </div>
            ))}
            {(() => {
              const storico = datiEstrat.storico_mensile ?? [];
              return (
                <div style={{ borderTop:`1px solid #1e1e1e`, paddingTop:10, marginTop:4 }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                    <span style={{ color:C.textDim, fontSize:12 }}>Storico mensile</span>
                    <span style={{ background: storico.length > 0 ? C.greenDim : "#2a1500", color: storico.length > 0 ? C.green : "#f97316", fontSize:10, fontWeight:700, borderRadius:20, padding:"2px 8px" }}>
                      {storico.length > 0 ? `${storico.length} mesi estratti` : "Non trovato"}
                    </span>
                  </div>
                  {storico.length > 0 && (
                    <div style={{ display:"flex", flexWrap:"wrap", gap:4 }}>
                      {storico.slice(-6).map((s,i) => (
                        <div key={i} style={{ background:C.surface2, borderRadius:8, padding:"3px 8px", fontSize:10 }}>
                          <span style={{ color:C.textMid }}>{s.mese?.slice(0,7)} </span>
                          <span style={{ color:C.text, fontWeight:600 }}>{s.consumo}</span>
                        </div>
                      ))}
                      {storico.length > 6 && <span style={{ color:C.textDim, fontSize:10, alignSelf:"center" }}>+{storico.length-6} altri</span>}
                    </div>
                  )}
                  {storico.length === 0 && <p style={{ color:C.textDim, fontSize:11, margin:0, lineHeight:1.5 }}>Il grafico mostrerà solo il periodo di questa bolletta.</p>}
                </div>
              );
            })()}
          </div>
          
          <button disabled={!hasPod} onClick={hasPod ? salva : undefined} style={{ width:"100%", padding:"16px", borderRadius:18, background: hasPod ? C.green : C.surface2, border: hasPod ? "none" : `1px solid ${C.border}`, cursor: hasPod ? "pointer" : "not-allowed", display:"flex", alignItems:"center", justifyContent:"center", gap:10, opacity: hasPod ? 1 : 0.6 }}>
            <Save size={18} color={hasPod ? "#fff" : C.textDim} />
            <span style={{ color: hasPod ? "#fff" : C.textDim, fontSize:15, fontWeight:700 }}>{hasPod ? "Salva bolletta" : "Impossibile salvare"}</span>
          </button>
          
          <button onClick={reset} style={{ width:"100%", padding:"14px", borderRadius:18, background:C.surface, border:`1px solid ${C.border}`, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:10 }}>
            <RotateCcw size={16} color={C.textDim} />
            <span style={{ color:C.textDim, fontSize:14 }}>Riprova</span>
          </button>
        </div>
      )}

      {fase === "saving" && (
        <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:20, padding:32, display:"flex", flexDirection:"column", alignItems:"center", gap:16 }}>
          <Loader2 size={36} color={C.green} style={{ animation:"spin 1s linear infinite" }} />
          <p style={{ color:C.text, fontSize:15, fontWeight:700, margin:0 }}>Salvataggio in corso...</p>
        </div>
      )}

      {fase === "saved" && (
        <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
          <div style={{ background:"#0d1a0d", border:`1px solid ${C.green}33`, borderRadius:20, padding:28, display:"flex", flexDirection:"column", alignItems:"center", gap:14 }}>
            <CheckCircle size={40} color={C.green} />
            <div style={{ textAlign:"center" }}>
              <p style={{ color:C.green, fontSize:16, fontWeight:700, margin:"0 0 6px" }}>Bolletta salvata!</p>
              <p style={{ color:C.textDim, fontSize:12, margin:0, lineHeight:1.6 }}>Torna alla Home per vedere i grafici aggiornati.</p>
            </div>
          </div>
          <button onClick={reset} style={{ width:"100%", padding:"14px", borderRadius:18, background:C.surface, border:`1px solid ${C.border}`, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:10 }}>
            <RotateCcw size={16} color={C.textDim} />
            <span style={{ color:C.textDim, fontSize:14 }}>Carica un'altra bolletta</span>
          </button>
        </div>
      )}

      {fase === "error" && (
        <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
          <div style={{ background:C.redDim, border:`1px solid ${C.red}33`, borderRadius:20, padding:24, display:"flex", flexDirection:"column", alignItems:"center", gap:14 }}>
            <AlertCircle size={36} color={C.red} />
            <div style={{ textAlign:"center" }}>
              <p style={{ color:C.red, fontSize:14, fontWeight:700, margin:"0 0 8px" }}>Errore</p>
              <p style={{ color:C.textDim, fontSize:12, margin:0, lineHeight:1.6 }}>{errore}</p>
            </div>
          </div>
          <button onClick={reset} style={{ width:"100%", padding:"14px", borderRadius:18, background:C.surface, border:`1px solid ${C.border}`, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:10 }}>
            <RotateCcw size={16} color={C.textDim} />
            <span style={{ color:C.textDim, fontSize:14 }}>Riprova</span>
          </button>
        </div>
      )}

      <input ref={fileRef} type="file" accept=".pdf,application/pdf" style={{ display:"none" }} onChange={e => parseFiles(Array.from(e.target.files))} />
      <input ref={imgRef} type="file" accept="image/*" multiple style={{ display:"none" }} onChange={e => parseFiles(Array.from(e.target.files))} />

      <style>{`@keyframes spin { from{transform:rotate(0deg)} to{transform:rotate(360deg)} }`}</style>
    </div>
  );
}

// Funzione re-inserita per formattare le date
function fmt(iso) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleDateString("it-IT", { month:"short", year:"numeric" }); }
  catch { return iso; }
}