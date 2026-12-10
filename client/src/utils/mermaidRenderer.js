/**
 * Renders a Mermaid definition using the bundled `mermaid` library with theme awareness
 * and a safe fallback payload whenever syntax parsing or rendering fails.
 */
export async function renderMermaidWithFallback(
  definition,
  { theme = "light", idPrefix = "mmd", mermaidLib } = {}
) {
  const source = String(definition || "").trim();
  if (!source) {
    return {
      ok: false,
      svg: "",
      rawDefinition: source,
      error: "Empty diagram definition.",
    };
  }
  if (!mermaidLib) {
    return {
      ok: false,
      svg: "",
      rawDefinition: source,
      error: "Mermaid renderer unavailable.",
    };
  }

  try {
    const mermaidTheme = theme === "dark" ? "dark" : "default";
    mermaidLib.initialize({
      startOnLoad: false,
      theme: mermaidTheme,
      securityLevel: "strict",
    });

    if (typeof mermaidLib.parse === "function") {
      await mermaidLib.parse(source);
    }

    const renderId = `${idPrefix}-${Math.random().toString(36).slice(2, 9)}`;
    const rendered = await mermaidLib.render(renderId, source);
    return {
      ok: true,
      svg: rendered?.svg || "",
      rawDefinition: source,
      error: "",
    };
  } catch (err) {
    return {
      ok: false,
      svg: "",
      rawDefinition: source,
      error: err?.message || "Invalid Mermaid syntax.",
    };
  }
}
