// Read only the identifiers needed by the local picker. Never forward CLI settings or tokens.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function validModel(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(value)
}

function text(path) {
  try {
    const file = statSync(path)
    if (file.isFile() && file.size <= 4 * 1024 * 1024) return readFileSync(path, 'utf8')
  } catch {}
  return ''
}

function json(path) {
  try {
    return JSON.parse(text(path))
  } catch {
    return null
  }
}

export function agentModels() {
  const codex = process.env.CODEX_HOME || join(homedir(), '.codex')
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  // Only a simple top-level model setting is a reliable hint. Ignore nested profiles.
  const top = text(join(codex, 'config.toml')).split(/^\s*\[/m, 1)[0]
  const configured = top.match(/^\s*model\s*=\s*(["'])([^"'\r\n]+)\1\s*(?:#.*)?$/m)?.[2]
  const cache = json(join(codex, 'models_cache.json'))?.models
  const choices = Array.isArray(cache)
    ? cache
        .filter((m) => m?.visibility === 'list' && validModel(m.slug))
        .map((m) => m.slug)
        .slice(0, 60)
    : []
  const anthropic = process.env.ANTHROPIC_MODEL || json(join(claude, 'settings.json'))?.model
  return {
    codex: { configured: validModel(configured) ? configured : '', choices },
    claude: {
      configured: validModel(anthropic) ? anthropic : '',
      choices: ['sonnet', 'opus', 'haiku'],
    },
    ollama: { configured: '', choices: [] },
  }
}
