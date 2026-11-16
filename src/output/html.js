import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const TEMPLATE_DIR = join(__dirname, 'template');

async function readTemplate(filename) {
  return readFile(join(TEMPLATE_DIR, filename), 'utf-8');
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);
}

// JSON inside <script>: escape `<` so no `</script>` or `<!--` survives, and the
// two line separators that older engines treat as newlines.
export function scriptSafeJSON(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export async function generateHTML(reportData) {
  const [template, styles, script] = await Promise.all([
    readTemplate('index.html'),
    readTemplate('styles.css'),
    readTemplate('app.js'),
  ]);

  // the page only reads part of the report; the rest would just make the file bigger
  const { _detail, organization, duplicates, ...insights } = reportData.insights || {};
  if (duplicates) {
    const shown = duplicates.groups.filter(g => !g.test);
    insights.duplicates = {
      percent: duplicates.percent,
      groups: shown.slice(0, 50),
      totalGroups: shown.length,
      testGroups: duplicates.groups.length - shown.length,
    };
  }
  const cleaned = {
    ...reportData,
    insights,
    files: reportData.files.map(f => {
      const { content, fullPath, references, metrics, ...rest } = f;
      const { functionComplexity, ...fileMetrics } = metrics || {};
      return {
        ...rest,
        metrics: fileMetrics,
        functions: (rest.functions || []).map(({ loc, ...fn }) => fn),
      };
    })
  };

  const dataScript = 'window.__DEEP_SVELTEKIT__ = ' + scriptSafeJSON(cleaned) + ';';

  const projectName = escapeHtml((reportData.meta && reportData.meta.name) || 'project');
  const version = escapeHtml((reportData.meta && reportData.meta.version) || '1.0.0');

  // function replacers, so `$&` and `$$` in the inserted text stay as they are
  let html = template;
  html = html.replace('{{STYLES}}', () => styles);
  html = html.replace('{{SCRIPT}}', () => script);
  html = html.replace('{{DATA}}', () => dataScript);
  html = html.replaceAll('{{PROJECT_NAME}}', () => projectName);
  html = html.replaceAll('{{VERSION}}', () => version);

  return html;
}

export async function writeHTML(reportData, outputPath) {
  const html = await generateHTML(reportData);
  await writeFile(outputPath, html, 'utf-8');
  return outputPath;
}
