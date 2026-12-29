import { Request, Response } from "express";
import OpenAI from "openai";
import { withSecureApiEndpoint } from "../_utils";
import { requireAdminUser } from "./_helper";
import { PROMPT_MASSIMAZIONE } from "../genai/documentAnalysisAgent/_prompts";
import { MAX_INPUT_CHARS_DOCUMENT } from "../_constants";
import { ReasoningAdminRequestBody, ReasoningAdminResponse } from "./_interfaces";
import { logSafeError } from "../_logging";
import { anonymizeSentenceFields } from "../privacy/sentenceAnonymization";
import { partySurnamesOf } from "../mpc/anonimizza";

// La funzione ha 300 secondi in tutto: la somma dei due limiti deve restare sotto.
const DEEPSEEK_TIMEOUT_MS = 75_000;
const OPENAI_TIMEOUT_MS = 150_000;
/** Dopo un timeout di DeepSeek si va direttamente su OpenAI per questo tempo (memoria della singola istanza). */
const DEEPSEEK_COOLDOWN_MS = 10 * 60_000;

let deepseekPausedUntil = 0;

class ProviderTimeoutError extends Error {}

/**
 * Limite di tempo sull'intera chiamata, lettura del corpo e tentativi interni dell'SDK compresi.
 * L'opzione `timeout` dell'SDK non basta: si disattiva all'arrivo degli header, mentre DeepSeek sotto carico
 * risponde subito 200 e poi invia righe vuote anche per 10 minuti.
 */
async function withDeadline<T>(ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await call(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new ProviderTimeoutError("Tempo massimo superato");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function generateMassimazioneJson(
  client: OpenAI,
  model: string,
  question: string,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: "Agisci come un esperto redattore giuridico. Restituisci esclusivamente JSON valido." },
      { role: "user", content: `${PROMPT_MASSIMAZIONE}\n\nTESTO DA ANALIZZARE:\n${question}` },
    ],
    response_format: { type: "json_object" },
  }, { signal });

  const rawContent = response.choices[0]?.message?.content ?? "";
  const cleanJson = rawContent.replace(/```json/gi, "").replace(/```/g, "").trim();
  return JSON.parse(cleanJson);
}

export async function executeReasoningAdmin(req: Request, res: Response): Promise<any> {
  return withSecureApiEndpoint(req, res, async (uid): Promise<void> => {
    // 1. Sanitizzazione e validazione input
    const body = (req.body ?? {}) as ReasoningAdminRequestBody;
    const question = typeof body.question === "string" ? body.question.trim() : "";

    if (!question) { 
      res.status(400).json({ error: "Bad Request: Invalid 'question'" }); 
      return; 
    }
    if (question.length > MAX_INPUT_CHARS_DOCUMENT) { 
      res.status(413).json({ error: "Payload Too Large: Question exceeds character limit" }); 
      return; 
    }

    if (!(await requireAdminUser(uid, res, "JURIO-REASONING-ADMIN"))) return;

    // 3. Logica di business: blocco preventivo per sentenze in oscuramento
    const normalizedText = question.replace(/\s+/g, ' ').toLowerCase();
    if (
      normalizedText.includes("la sentenza richiesta è in fase di valutazione per oscuramento") ||
      normalizedText.includes("la sentenza richiesta è in fase di oscuramento")
    ) {
      res.status(403).json({ 
        error: "oscuramento_in_corso", 
        details: "La sentenza è in fase di valutazione per oscuramento e non può essere elaborata." 
      });
      return;
    }

    let parsedJson: Record<string, unknown> | null = null;
    let providerUsed = "";
    let modelUsed = "";

    // 5. Chiamate LLM Multi-Provider
    // TENTATIVO 1: DEEPSEEK (saltato se è andato in timeout da poco e OpenAI è disponibile)
    const skipDeepseek = Boolean(process.env.OPENAI_API_KEY) && Date.now() < deepseekPausedUntil;
    if (!skipDeepseek) {
      try {
        if (!process.env.DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY mancante");

        const dsClient = new OpenAI({
          apiKey: process.env.DEEPSEEK_API_KEY,
          baseURL: "https://api.deepseek.com",
        });

        parsedJson = await withDeadline(DEEPSEEK_TIMEOUT_MS, (signal) =>
          generateMassimazioneJson(dsClient, "deepseek-chat", question, signal)
        );
        providerUsed = "deepseek";
        modelUsed = "deepseek-chat";
      } catch (dsError) {
        if (dsError instanceof ProviderTimeoutError) {
          deepseekPausedUntil = Date.now() + DEEPSEEK_COOLDOWN_MS;
          logSafeError("REASONING_DEEPSEEK_TIMEOUT_FALLING_BACK_TO_OPENAI", dsError);
        } else {
          logSafeError("REASONING_DEEPSEEK_FAILED_FALLING_BACK_TO_OPENAI", dsError);
        }
      }
    }

    // TENTATIVO 2: OPENAI FALLBACK
    if (!providerUsed) {
      if (!process.env.OPENAI_API_KEY) {
        console.error("[JURIO-REASONING-ADMIN] OPENAI_API_KEY mancante. Impossibile eseguire fallback.");
        res.status(500).json({ error: "Internal Server Error" });
        return;
      }

      const oaClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      parsedJson = await withDeadline(OPENAI_TIMEOUT_MS, (signal) =>
        generateMassimazioneJson(oaClient, "gpt-4o-mini", question, signal)
      );
      providerUsed = "openai_fallback";
      modelUsed = "gpt-4o-mini";
    }

    // 6. Risposta al client
    if (!parsedJson) {
      res.status(500).json({ error: "Failed to generate valid JSON structure." });
      return;
    }

    // La massimazione viene salvata in "sentences" e letta dalla web app così com'è: si anonimizza qui,
    // prima che arrivi al client, nonostante l'istruzione nel prompt (il modello a volte cita le parti).
    // I cognomi si cercano anche nel testo integrale ricevuto: nell'intestazione le parti compaiono per esteso
    // ("proposto da ROSSI MARIO"), mentre la massima le richiama spesso solo per cognome ("il Rossi").
    const anonymized = { ...parsedJson, ...anonymizeSentenceFields(parsedJson, partySurnamesOf(question)) };

    const responsePayload: ReasoningAdminResponse = {
      message: anonymized,
      status: "SENT_BY_BOT",
      model: modelUsed, 
      provider: providerUsed
    };

    res.status(200).json(responsePayload);
  });
}