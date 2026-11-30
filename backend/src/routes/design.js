import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { authenticate } from '../middleware/auth.js';
import { makeModel, AGENT_PROVIDERS, GROQ_BUILDER_MODEL, BEDROCK_BUILDER_MODEL } from '../utils/llm.js';
import { getCreditBalance, chargeUsage } from '../services/credits.js';
import prisma from '../db/index.js';

const router = Router();
const designPath = '.design/studio.json';
router.get('/projects', authenticate, async (req, res) => {
  try {
    const projects = await prisma.project.findMany({ where: { userId: req.user.id, status: 'design' }, select: { id: true, name: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } });
    res.json({ projects });
  } catch (error) { console.error('[design/list]', error.message); res.status(500).json({ error: 'Could not load designs.' }); }
});
router.get('/projects/:id', authenticate, async (req, res) => {
  try {
    const project = await prisma.project.findFirst({ where: { id: req.params.id, userId: req.user.id, status: 'design' }, select: { id: true, files: { where: { path: designPath }, select: { content: true } } } });
    if (!project?.files[0]?.content) return res.status(404).json({ error: 'Design not found.' });
    res.json({ id: project.id, ...JSON.parse(project.files[0].content) });
  } catch (error) { console.error('[design/get]', error.message); res.status(500).json({ error: 'Could not load design.' }); }
});
router.post('/projects', authenticate, async (req, res) => {
  const { design, messages } = req.body ?? {};
  if (!design || typeof design.title !== 'string' || !Array.isArray(design.screens) || !design.screens.length || !Array.isArray(messages)) return res.status(400).json({ error: 'Invalid design.' });
  const content = JSON.stringify({ design, messages });
  if (content.length > 500000) return res.status(413).json({ error: 'Design is too large.' });
  try {
    const project = await prisma.project.create({ data: { userId: req.user.id, name: design.title.slice(0, 100) || 'Untitled design', status: 'design', files: { create: { path: designPath, content } } }, select: { id: true } });
    res.status(201).json(project);
  } catch (error) { console.error('[design/create]', error.message); res.status(500).json({ error: 'Could not save design.' }); }
});
router.put('/projects/:id', authenticate, async (req, res) => {
  const { design, messages } = req.body ?? {};
  if (!design || typeof design.title !== 'string' || !Array.isArray(design.screens) || !design.screens.length || !Array.isArray(messages)) return res.status(400).json({ error: 'Invalid design.' });
  const content = JSON.stringify({ design, messages });
  if (content.length > 500000) return res.status(413).json({ error: 'Design is too large.' });
  try {
    const project = await prisma.project.findFirst({ where: { id: req.params.id, userId: req.user.id, status: 'design' }, select: { id: true } });
    if (!project) return res.status(404).json({ error: 'Design not found.' });
    await prisma.project.update({ where: { id: project.id }, data: { name: design.title.slice(0, 100) || 'Untitled design', files: { upsert: { where: { projectId_path: { projectId: project.id, path: designPath } }, update: { content }, create: { path: designPath, content } } } } });
    res.json({ id: project.id });
  } catch (error) { console.error('[design/save]', error.message); res.status(500).json({ error: 'Could not save design.' }); }
});
// Create a separate coding project with an immutable snapshot of the screens.
router.post('/build-project', authenticate, async (req, res) => {
  const design = req.body?.design;
  if (!design || typeof design.title !== 'string' || !Array.isArray(design.screens) || !design.screens.length || design.screens.length > 3 || design.screens.some((screen) => typeof screen?.html !== 'string' || screen.html.length > 30000)) return res.status(400).json({ error: 'Invalid design reference.' });
  try {
    const reference = JSON.stringify({ title: design.title.slice(0, 100), screens: design.screens.map((screen) => ({ name: String(screen.name || 'Screen').slice(0, 80), device: screen.device === 'desktop' ? 'desktop' : 'mobile', html: screen.html })) });
    const project = await prisma.project.create({ data: { userId: req.user.id, name: `${design.title.slice(0, 70) || 'Untitled'} app`, description: 'Build an application based on a Design Studio reference.', files: { create: { path: '.design/reference.json', content: reference } } } });
    res.status(201).json({ project });
  } catch (error) { console.error('[design/build-project]', error.message); res.status(500).json({ error: 'Could not create coding project.' }); }
});
// Read complete objects from a JSON screens array while the model is still
// producing the rest of its response. Strings may contain escaped braces.
function completeScreens(text) {
  const start = /"screens"\s*:\s*\[/.exec(text);
  if (!start) return [];
  const screens = [];
  let depth = 0, begin = -1, quoted = false, escaped = false;
  for (let i = start.index + start[0].length; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '{') { if (depth++ === 0) begin = i; }
    else if (char === '}' && depth > 0 && --depth === 0) {
      try { const screen = JSON.parse(text.slice(begin, i + 1)); if (typeof screen.html === 'string' && screen.html.trim()) screens.push(screen); } catch { /* Wait for final validation. */ }
    } else if (char === ']' && depth === 0) break;
  }
  return screens;
}
router.post('/generate', authenticate, async (req, res) => {
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  if (!prompt || prompt.length > 4000) return res.status(400).json({ error: 'Enter a prompt of up to 4000 characters.' });
  try {
    const balance = await getCreditBalance(req.user.id);
    if (!balance || (!balance.unlimited && Number(balance.creditBalanceUsd) <= 0)) return res.status(402).json({ error: 'Your AI credit has been used.' });
    const provider = AGENT_PROVIDERS.builder;
    const model = makeModel('builder', 0.4, provider === 'groq' ? 900 : 8192);
    const previous = Array.isArray(req.body?.screens) ? req.body.screens.slice(0, 3).map((screen) => ({ name: String(screen?.name || '').slice(0, 80), device: screen?.device === 'desktop' ? 'desktop' : 'mobile', html: String(screen?.html || '').slice(0, 12000) })) : [];
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    const send = (event) => { if (!res.destroyed) res.write(`${JSON.stringify(event)}\n`); };
    send({ type: 'status', message: 'Planning your screens...' });
    const stream = await model.stream([
      new SystemMessage(`You are a senior product designer creating high-fidelity UI mockups. Return only valid JSON: {"title":"project title","screens":[{"name":"screen name","device":"mobile or desktop","html":"complete self-contained HTML document with inline CSS"}]}. Produce 2 or 3 coherent screens for the requested product or flow, not presentation slides. Choose desktop for dashboards and desktop websites, mobile for mobile apps, and follow any explicit device request. Desktop screens render at 1280px; mobile screens render at 390px.
First decide on the product's audience, visual direction, layout, and a restrained palette. Create a consistent, specific identity across screens: deliberate type scale, spacing, surfaces, contrast, typography and interaction states. Design the full viewport with credible navigation, useful sample content, aligned grids, considered whitespace, and realistic density. For a dashboard, show a real product workspace with navigation, a clear main area and meaningful data, not a marketing hero. Avoid generic gradient backgrounds, neon on black, default emoji icons, identical rounded cards, repetitive hero text, fake browser chrome and placeholder copy. Use simple inline SVG icons if useful; make them visually consistent. Use CSS to create charts or illustrations when relevant. Do not force every product into the same aesthetic; follow the user's visual direction.
Keep layouts within the viewport: box-sizing border-box, responsive grids, no fixed widths wider than the screen, and no horizontal overflow. Make text readable and controls clearly distinguishable. Inline all CSS and SVG; no JavaScript, external assets, forms, links, remote fonts or URLs. Return complete screen HTML in every response. When previous screens are provided, preserve the design and apply the requested change. No markdown fences.`),
      new HumanMessage(`${prompt}${previous.length ? `\n\nCurrent screens to refine:\n${JSON.stringify(previous)}` : ''}`),
    ]);
    let content = '';
    let usage;
    let emitted = 0;
    let startedWriting = false;
    const ids = [];
    for await (const chunk of stream) {
      usage = chunk.usage_metadata ?? chunk.response_metadata?.usage ?? usage;
      const part = typeof chunk.content === 'string' ? chunk.content : (Array.isArray(chunk.content) ? chunk.content.map((item) => item.text || '').join('') : '');
      if (part && !startedWriting) { startedWriting = true; send({ type: 'status', message: 'Designing the first screen...' }); }
      content += part;
      const ready = completeScreens(content).slice(0, 3);
      while (emitted < ready.length) {
        const screen = ready[emitted];
        const id = randomUUID(); ids.push(id);
        send({ type: 'screen', screen: { id, name: String(screen.name || 'Screen').slice(0, 80), device: screen.device === 'desktop' ? 'desktop' : 'mobile', html: screen.html.slice(0, 30000) }, index: emitted });
        emitted++;
      }
    }
    let billingWarning = false;
    if (usage) {
      try {
        await chargeUsage({ userId: req.user.id, jobId: `design-${randomUUID()}`, agent: 'designer', provider, model: provider === 'groq' ? GROQ_BUILDER_MODEL : provider === 'bedrock' ? BEDROCK_BUILDER_MODEL : null, usage });
      } catch (error) {
        billingWarning = true;
        console.error('[design/billing] Unable to record AI usage:', error.message);
      }
    }
    const json = content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1);
    let parsed;
    let partial = false;
    try {
      parsed = JSON.parse(json);
    } catch (error) {
      let recovered = completeScreens(content);
      if (!recovered.length) {
        // A single long HTML string can exhaust the model's output budget or
        // contain invalid JSON escaping. Retry once as raw HTML instead of
        // discarding the request; the UI still isolates it in its iframe.
        send({ type: 'status', message: 'Retrying as one complete screen...' });
        const fallback = await model.invoke([
          new SystemMessage('Create one polished, complete UI screen as a self-contained HTML document with inline CSS. Follow the requested product and visual style. Use realistic content, responsive layout and no horizontal overflow. Return raw HTML only, starting with <!doctype html> and ending with </html>. No markdown, scripts, external resources or remote URLs. Keep the document compact and complete.'),
          new HumanMessage(`${prompt}${previous.length ? `\n\nExisting design for context:\n${JSON.stringify(previous.slice(0, 1))}` : ''}`),
        ]);
        const fallbackUsage = fallback.usage_metadata ?? fallback.response_metadata?.usage;
        if (fallbackUsage) {
          try { await chargeUsage({ userId: req.user.id, jobId: `design-${randomUUID()}`, agent: 'designer', provider, model: provider === 'groq' ? GROQ_BUILDER_MODEL : provider === 'bedrock' ? BEDROCK_BUILDER_MODEL : null, usage: fallbackUsage }); }
          catch (billingError) { billingWarning = true; console.error('[design/billing] Unable to record retry usage:', billingError.message); }
        }
        const raw = (typeof fallback.content === 'string' ? fallback.content : (Array.isArray(fallback.content) ? fallback.content.map((part) => part.text || '').join('') : '')).replace(/^\s*```(?:html)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
        if (!/<(?:!doctype\s+html|html|body)\b/i.test(raw) || !/<\/html\s*>/i.test(raw)) throw new Error('The AI returned an incomplete screen.');
        recovered = [{ name: 'Main screen', device: /\b(?:desktop|website|portfolio|web app|dashboard)\b/i.test(prompt) ? 'desktop' : 'mobile', html: raw }];
      }
      // The model may hit its output limit halfway through a later screen.
      // Keep only complete screen objects; never render incomplete HTML.
      const titleMatch = /"title"\s*:\s*("(?:\\.|[^"\\])*")/.exec(content);
      let title = 'Generated design';
      if (titleMatch) { try { title = JSON.parse(titleMatch[1]); } catch { /* Keep fallback title. */ } }
      parsed = { title, screens: recovered };
      partial = true;
      console.warn(`[design/generate] Incomplete response; recovered ${recovered.length} complete screen(s).`);
    }
    if (!Array.isArray(parsed.screens) || !parsed.screens.length) throw new Error('The model returned no screens.');
    const screens = parsed.screens.slice(0, 3).filter((screen) => typeof screen?.html === 'string' && screen.html.trim()).map((screen, index) => ({ id: ids[index] || randomUUID(), name: String(screen.name || 'Screen').slice(0, 80), device: screen.device === 'desktop' ? 'desktop' : 'mobile', html: screen.html.slice(0, 30000) }));
    if (!screens.length) throw new Error('The model returned empty screens.');
    send({ type: 'complete', design: { title: String(parsed.title || 'Untitled design').slice(0, 100), screens, billingWarning, partial } });
    res.end();
  } catch (error) {
    console.error('[design/generate]', error.message);
    const detail = String(error?.message || '');
    const message = /unterminated|unexpected end|json|no screens|empty screens/i.test(detail)
      ? 'The AI response was incomplete. Try a smaller change or fewer screens.'
      : /rate.limit|quota|too many requests|429/i.test(detail)
        ? 'The AI provider is rate-limiting requests. Wait a moment and try again.'
        : /timeout|timed out|abort/i.test(detail)
          ? 'The AI provider took too long. Try again with a smaller change.'
          : 'The design service could not complete this request. Check the backend log for details.';
    if (res.headersSent) { if (!res.destroyed) res.end(`${JSON.stringify({ type: 'error', message })}\n`); }
    else res.status(502).json({ error: message });
  }
});
export default router;
