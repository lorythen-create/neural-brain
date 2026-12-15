export default async function handler(req, res) {
  // Solo richieste POST
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Metodo non consentito" });
  }

  const { title, content } = req.body || {};

  if (!title && !content) {
    return res.status(400).json({ error: "Manca titolo o contenuto della nota" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Chiave Gemini non configurata" });
  }

  const prompt = `
Sei un assistente che aiuta a costruire un "secondo cervello" digitale.
Analizza questa nota e proponi:
1. 3-6 concetti importanti (parole o frasi corte)
2. 2-5 relazioni possibili tra questi concetti

Rispondi SOLO in JSON valido, senza testo prima o dopo, con questa struttura esatta:
{
  "concepts": [
    { "name": "Nome concetto", "category": "Idea|Persona|Progetto|Altro", "description": "breve descrizione" }
  ],
  "relations": [
    { "source": "Nome concetto A", "target": "Nome concetto B", "type": "tipo di relazione" }
  ]
}

Nota da analizzare:
Titolo: ${title || "(senza titolo)"}
Contenuto: ${content || "(vuoto)"}
`;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 1024
          }
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error(data);
      return res.status(500).json({ error: "Errore da Gemini", details: data });
    }

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
    
    // Pulisce eventuali ```json ... ```
    const cleaned = text.replace(/```json|```/g, "").trim();
    
    let suggestions;
    try {
      suggestions = JSON.parse(cleaned);
    } catch (e) {
      return res.status(500).json({ 
        error: "Risposta di Gemini non valida", 
        raw: text 
      });
    }

    return res.status(200).json(suggestions);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Errore interno", message: err.message });
  }
}
