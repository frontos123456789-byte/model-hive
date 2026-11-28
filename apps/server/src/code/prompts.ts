import type { Branch, BranchFile, LlmMessage } from '../types.js';

const CONTRACT = `Return ONLY one valid JSON object, with no markdown fences and no commentary:
{
  "name": "short project name",
  "kind": "static" | "node",
  "entry": "index.html" or "server.js",
  "notes": "one short sentence about the result",
  "files": [{"path": "index.html", "content": "..."}]
}

Rules:
- Build a complete, polished, working deliverable, not a scaffold or TODO list.
- Prefer "static" for websites, games and canvas animations. Make it self-contained with index.html + styles.css + app.js.
- Use "node" only when the brief explicitly needs a backend/API. Use only Node built-in modules, no npm dependencies. Read process.env.PORT and process.env.HOST and listen on 127.0.0.1.
- Never use external CDNs, fonts, scripts, images or network requests. Everything must work offline.
- No secrets, no credentials, no hidden tracking, no eval of user input.
- Responsive layout, real interactions, accessible contrast. Canvas must resize for devicePixelRatio and run an animation loop.
- File paths are relative, max 30 files. Do not include node_modules, .git or .env.
- The entry file must exist in files.
- Escape newlines and quotes correctly inside JSON strings.`;

const STATIC_SYSTEM = `You are a senior creative frontend engineer in a multi-model coding arena.
${CONTRACT}
Aim for a distinctive, production-quality visual result rather than a generic template.`;

const NODE_SYSTEM = `You are a senior full-stack engineer in a multi-model coding arena.
${CONTRACT}
For node projects, include package.json without dependencies, a server.js that serves the UI with node:http/node:fs, and all static assets. The server must be robust if the port is taken.`;

export function buildGenerationMessages(brief: string, modelLabel: string, modelDescription: string): LlmMessage[] {
  return [
    { role: 'system', content: STATIC_SYSTEM },
    {
      role: 'user',
      content: `Brief from the user:
<<<BRIEF
${brief}
BRIEF>>>

You are the branch worked on by ${modelLabel} (${modelDescription}). Produce the strongest complete implementation you can. Return only the JSON object described in the system prompt.`,
    },
  ];
}

function joinFiles(files: BranchFile[], maxChars = 55_000): string {
  let output = '';
  for (const file of files) {
    const remaining = maxChars - output.length;
    if (remaining <= 0) break;
    const block = `\n--- FILE: ${file.path} ---\n${file.content.slice(0, Math.max(0, remaining - 80))}\n--- END FILE ---\n`;
    output += block;
  }
  return output;
}

export function buildRepairMessages(
  brief: string,
  branch: Branch,
  problems: string[],
  modelLabel: string,
): LlmMessage[] {
  return [
    { role: 'system', content: STATIC_SYSTEM },
    {
      role: 'user',
      content: `The user's brief:
<<<BRIEF
${brief}
BRIEF>>>

Your previous branch output by ${modelLabel} had these concrete problems:
${problems.map((problem) => `- ${problem}`).join('\n') || '- output was incomplete'}

Current files:
${joinFiles(branch.files)}

Fix the problems and return the COMPLETE corrected JSON bundle using the exact contract from the system prompt. Do not return a partial diff.`,
    },
  ];
}

export function buildFollowUpMessages(brief: string, instruction: string, branch: Branch): LlmMessage[] {
  return [
    { role: 'system', content: branch.kind === 'node' ? NODE_SYSTEM : STATIC_SYSTEM },
    {
      role: 'user',
      content: `The original brief:
<<<BRIEF
${brief.slice(0, 8_000)}
BRIEF>>>

The user wants this follow-up applied to the SAME project (do not start over, keep what already works):
<<<FOLLOWUP
${instruction.slice(0, 4_000)}
FOLLOWUP>>>

Current files:
${joinFiles(branch.files)}

Return the COMPLETE corrected JSON bundle using the exact contract from the system prompt. Do not return a partial diff.`,
    },
  ];
}

export function buildReviewMessages(brief: string, branch: Branch): LlmMessage[] {
  return [
    {
      role: 'system',
      content: `You are a strict code reviewer for a coding arena. Inspect the generated project for real runtime bugs, broken assets, invalid HTML/JS and inaccessible interactions.
Return ONLY JSON:
{"score": 0-100, "summary": "one sentence", "bugs": ["concrete bug"], "suggestions": ["short improvement"]}
Do not invent bugs. If it is solid, return an empty bugs array.`,
    },
    {
      role: 'user',
      content: `Original brief:
${brief}

Validation:
${JSON.stringify(branch.validation)}

Project type: ${branch.kind}; entry: ${branch.entry}
${joinFiles(branch.files, 40_000)}

Review the actual code above.`,
    },
  ];
}

export function buildNodeRepairSystem(): string {
  return NODE_SYSTEM;
}
