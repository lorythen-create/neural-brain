import { timingSafeEqual } from "node:crypto";

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

function authorized(req) {
  const expected = process.env.BRAIN_TOKEN || "";
  if (!expected) return false;
  const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const fromQuery = req.query && req.query.key ? String(req.query.key) : "";
  return safeEqual(bearer, expected) || safeEqual(fromQuery, expected);
}

function uid() {
  return process.env.BRAIN_USER_ID;
}

async function sb(path, options = {}) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  const base = process.env.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1";
  const headers = { apikey: key, "Content-Type": "application/json", ...(options.headers || {}) };
  if (!key.startsWith("sb_")) headers.Authorization = "Bearer " + key;
  const r = await fetch(base + path, { ...options, headers });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) {}
  if (!r.ok) {
    throw new Error((data && (data.message || data.hint)) || "Errore Supabase " + r.status);
  }
  return data;
}

async function getNotes() {
  return await sb(
    `/notes?select=id,title,content,tags,updated_at&user_id=eq.${uid()}&order=updated_at.desc&limit=500`
  );
}

async function getConcepts() {
  return await sb(`/concepts?select=id,name&user_id=eq.${uid()}&limit=2000`);
}

async function ensureConcept(name, category, description) {
  const clean = String(name || "").trim();
  if (!clean) throw new Error("Nome del concetto mancante");
  const list = await getConcepts();
  const found = list.find((c) => c.name.trim().toLowerCase() === clean.toLowerCase());
  if (found) return { id: found.id, created: false };
  const data = await sb("/concepts", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      user_id: uid(),
      name: clean,
      category: category ? String(category) : null,
      description: description ? String(description) : null
    })
  });
  return { id: data[0].id, created: true };
}

const TOOLS = [
  {
    name: "search_notes",
    description:
      "Cerca nelle note del brain dell'utente. Con query vuota restituisce le note più recenti. Usalo per rispondere in base a ciò che l'utente ha già scritto.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Parole da cercare" },
        limit: { type: "number", description: "Numero massimo di note (default 8, massimo 20)" }
      }
    }
  },
  {
    name: "read_note",
    description: "Legge una nota intera, per titolo oppure per id.",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string" }, id: { type: "string" } }
    }
  },
  {
    name: "save_note",
    description:
      "Salva una nota nel brain. Se esiste già una nota con lo stesso titolo, aggiunge il testo in fondo senza cancellare nulla. Usalo quando l'utente chiede di salvare o ricordare qualcosa, o di salvare la conversazione (in quel caso scrivi un riassunto chiaro).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } }
      },
      required: ["title", "content"]
    }
  },
  {
    name: "add_concept",
    description: "Aggiunge un concetto al brain (se esiste già un concetto con lo stesso nome non crea duplicati).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        category: { type: "string", description: "Per esempio Idea, Persona, Progetto, Altro" },
        description: { type: "string" }
      },
      required: ["name"]
    }
  },
  {
    name: "add_relation",
    description:
      "Collega due concetti con una relazione (es. 'ispira', 'è parte di'). Se i concetti non esistono li crea.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "Nome del concetto di partenza" },
        target: { type: "string", description: "Nome del concetto di arrivo" },
        type: { type: "string", description: "Tipo di relazione" }
      },
      required: ["source", "target", "type"]
    }
  }
];

const impl = {
  async search_notes(args) {
    const q = String(args.query || "").trim().toLowerCase();
    const limit = Math.min(Math.max(parseInt(args.limit) || 8, 1), 20);
    const notes = await getNotes();
    let list = notes;
    if (q) {
      const words = q.split(/\s+/).filter(Boolean);
      list = notes
        .map((n) => {
          const hay = (n.title + " " + (n.content || "") + " " + (n.tags || []).join(" ")).toLowerCase();
          return { n, score: words.filter((w) => hay.includes(w)).length };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.n);
    }
    list = list.slice(0, limit);
    if (!list.length) return "Nessuna nota trovata.";
    return list
      .map((n) => {
        const tags = (n.tags || []).length ? " [" + n.tags.join(", ") + "]" : "";
        const body = (n.content || "").slice(0, 1500);
        return `# ${n.title}${tags}\n(id: ${n.id}, aggiornata: ${String(n.updated_at).slice(0, 10)})\n${body}`;
      })
      .join("\n\n---\n\n");
  },

  async read_note(args) {
    const notes = await getNotes();
    let n = null;
    if (args.id) n = notes.find((x) => x.id === String(args.id));
    if (!n && args.title) {
      n = notes.find((x) => x.title.trim().toLowerCase() === String(args.title).trim().toLowerCase());
    }
    if (!n) return "Nota non trovata.";
    const tags = (n.tags || []).length ? " [" + n.tags.join(", ") + "]" : "";
    return `# ${n.title}${tags}\n\n${(n.content || "").slice(0, 20000)}`;
  },

  async save_note(args) {
    const title = String(args.title || "").trim();
    const content = String(args.content || "").trim();
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    if (!title) throw new Error("Serve un titolo");
    const notes = await getNotes();
    const ex = notes.find((n) => n.title.trim().toLowerCase() === title.toLowerCase());
    if (ex) {
      const stamp = new Date().toISOString().slice(0, 10);
      const merged = (ex.content || "") + "\n\n--- " + stamp + " ---\n" + content;
      const newTags = [...new Set([...(ex.tags || []), ...tags])];
      await sb(`/notes?id=eq.${ex.id}&user_id=eq.${uid()}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ content: merged, tags: newTags, updated_at: new Date().toISOString() })
      });
      return `Testo aggiunto alla nota esistente "${ex.title}".`;
    }
    await sb("/notes", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ user_id: uid(), title, content, tags })
    });
    return `Nota creata: "${title}".`;
  },

  async add_concept(args) {
    const r = await ensureConcept(args.name, args.category, args.description);
    return r.created ? `Concetto creato: "${args.name}".` : `Il concetto "${args.name}" esiste già.`;
  },

  async add_relation(args) {
    const s = await ensureConcept(args.source);
    const t = await ensureConcept(args.target);
    if (s.id === t.id) throw new Error("Origine e destinazione coincidono");
    const type = String(args.type || "").trim() || "collegato a";
    const ex = await sb(
      `/relations?select=id&user_id=eq.${uid()}&source_concept_id=eq.${s.id}&target_concept_id=eq.${t.id}&type=eq.${encodeURIComponent(type)}&limit=1`
    );
    if (ex && ex.length) return "La relazione esiste già.";
    await sb("/relations", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        user_id: uid(),
        source_concept_id: s.id,
        target_concept_id: t.id,
        type
      })
    });
    return `Relazione creata: ${args.source} — ${type} → ${args.target}`;
  }
};

async function callTool(params) {
  const fn = impl[params && params.name];
  if (!fn) return { content: [{ type: "text", text: "Strumento sconosciuto" }], isError: true };
  try {
    const text = await fn((params && params.arguments) || {});
    return { content: [{ type: "text", text: String(text) }] };
  } catch (e) {
    return { content: [{ type: "text", text: "Errore: " + e.message }], isError: true };
  }
}

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (id === undefined || id === null) return null; // notifiche: nessuna risposta
  const ok = (result) => ({ jsonrpc: "2.0", id, result });

  if (method === "initialize") {
    const asked = params && params.protocolVersion;
    return ok({
      protocolVersion: SUPPORTED.includes(asked) ? asked : "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "neural-brain", version: "1.0.0" }
    });
  }
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS });
  if (method === "tools/call") return ok(await callTool(params));
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Metodo non supportato" } };
}

export default async function handler(req, res) {
  const needed = ["BRAIN_TOKEN", "BRAIN_USER_ID", "SUPABASE_URL", "SUPABASE_SERVICE_KEY"];
  if (needed.some((k) => !process.env[k]) || !/^[0-9a-f-]{36}$/i.test(process.env.BRAIN_USER_ID || "")) {
    return res.status(500).json({ error: "Configurazione mancante o non valida sul server" });
  }
  if (!authorized(req)) {
    return res.status(401).json({ error: "Non autorizzato" });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Metodo non consentito" });
  }

  try {
    const body = req.body;
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(handleRpc))).filter(Boolean);
      if (!out.length) return res.status(202).end();
      return res.status(200).json(out);
    }
    const out = await handleRpc(body);
    if (!out) return res.status(202).end();
    return res.status(200).json(out);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Errore interno" });
  }
}
