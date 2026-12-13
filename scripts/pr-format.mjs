const CONVENTIONAL_HEADER_RE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([a-z0-9][a-z0-9._/-]*\))?!?: \S/
const CJK_RE = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
const REQUIRED_PR_SECTIONS = ['Why', 'What', 'How', 'Tests']
const HEADING_RE = /^#{1,3}\s+([A-Za-z]+)\s*$/

export function containsNonEnglishCjk(text) {
  return CJK_RE.test(text)
}

export function parseGitLogCommits(raw) {
  if (!raw.trim()) return []
  return raw
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => {
      const [sha = '', subject = '', body = ''] = chunk.split('\x1f')
      return {
        sha: sha.trim(),
        subject: subject.trim(),
        body: body.trim()
      }
    })
    .filter((commit) => commit.sha.length > 0)
}

export function validateCommitMessages(commits) {
  const violations = []
  if (commits.length === 0) {
    violations.push('No commits found ahead of base branch')
    return { ok: false, violations }
  }

  for (const commit of commits) {
    const shortSha = commit.sha.slice(0, 7)
    if (!CONVENTIONAL_HEADER_RE.test(commit.subject)) {
      violations.push(
        `Commit ${shortSha} subject must follow Conventional Commits ("type(scope): description"): "${commit.subject}"`
      )
    }
    if (containsNonEnglishCjk(commit.subject) || containsNonEnglishCjk(commit.body)) {
      violations.push(`Commit ${shortSha} must be written in English only (no CJK characters)`)
    }
  }

  return { ok: violations.length === 0, violations }
}

export function validatePrTitle(title) {
  const violations = []
  const trimmed = (title ?? '').trim()
  if (!trimmed) {
    violations.push('PR title is required')
    return { ok: false, violations }
  }
  if (!CONVENTIONAL_HEADER_RE.test(trimmed)) {
    violations.push(
      `PR title must follow Conventional Commits ("type(scope): description"): "${trimmed}"`
    )
  }
  if (containsNonEnglishCjk(trimmed)) {
    violations.push('PR title must be written in English only (no CJK characters)')
  }
  return { ok: violations.length === 0, violations }
}

export function validatePrBody(body) {
  const violations = []
  const trimmed = (body ?? '').trim()
  if (!trimmed) {
    violations.push('PR body is required and must include ## Why, ## What, ## How, and ## Tests')
    return { ok: false, violations }
  }
  if (containsNonEnglishCjk(trimmed)) {
    violations.push('PR body must be written in English only (no CJK characters)')
  }

  const lines = trimmed.split(/\r?\n/)
  const sections = new Map()
  const order = []
  let activeSection = null

  for (const line of lines) {
    const headingMatch = line.trim().match(HEADING_RE)
    if (headingMatch) {
      const matched = REQUIRED_PR_SECTIONS.find(
        (name) => name.toLowerCase() === headingMatch[1].toLowerCase()
      )
      if (matched) {
        activeSection = matched
        if (!sections.has(matched)) {
          sections.set(matched, [])
          order.push(matched)
        }
        continue
      }
      activeSection = null
      continue
    }
    if (activeSection) {
      sections.get(activeSection).push(line)
    }
  }

  for (const section of REQUIRED_PR_SECTIONS) {
    if (!sections.has(section)) {
      violations.push(`PR body is missing required section "## ${section}"`)
      continue
    }
    const content = sections.get(section).join('\n').trim()
    if (!content) {
      violations.push(`PR body section "## ${section}" must not be empty`)
    }
  }

  if (order.length === REQUIRED_PR_SECTIONS.length) {
    const expectedOrder = REQUIRED_PR_SECTIONS.join(' -> ')
    const actualOrder = order.join(' -> ')
    if (actualOrder !== expectedOrder) {
      violations.push(
        `PR body sections must appear in order: ${expectedOrder} (got ${actualOrder})`
      )
    }
  }

  return { ok: violations.length === 0, violations }
}
