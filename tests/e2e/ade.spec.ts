import { expect, test } from '@playwright/test'

test.describe('Shumi Web ADE E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => {
      localStorage.clear()
      sessionStorage.clear()
    })
    await page.reload()
  })

  test('does not auto-sync history; imports sessions manually and renders structured tool diffs', async ({
    page
  }) => {
    // History sessions are NOT auto-imported on load
    await expect(page.getByText('Alpha legacy thread')).toBeHidden()
    await expect(page.getByText('Beta legacy thread')).toBeHidden()

    // Open manual import dialog and verify Harness -> Project -> Session grouping
    await page.locator('aside').getByRole('button', { name: 'Import', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const codexImportGroup = dialog.locator('[data-import-harness-group="codex"]')
    await expect(codexImportGroup).toBeVisible()
    await expect(
      codexImportGroup.locator('[data-import-project-group="C:\\\\workspace\\\\alpha"]')
    ).toBeVisible()
    await expect(
      codexImportGroup.locator('[data-import-project-group="C:\\\\workspace\\\\beta"]')
    ).toBeVisible()
    await expect(dialog.getByText('Alpha legacy thread')).toBeVisible()
    await expect(dialog.getByText('Beta legacy thread')).toBeVisible()

    // Collapse and expand harness and project groups inside the import dialog
    await dialog.getByRole('button', { name: 'Collapse Codex' }).click()
    await expect(dialog.getByText('Alpha legacy thread')).toBeHidden()
    await expect(dialog.getByText('Beta legacy thread')).toBeHidden()
    await dialog.getByRole('button', { name: 'Expand Codex' }).click()
    await dialog.getByRole('button', { name: 'Collapse alpha' }).click()
    await expect(dialog.getByText('Alpha legacy thread')).toBeHidden()
    await expect(dialog.getByText('Beta legacy thread')).toBeVisible()
    await dialog.getByRole('button', { name: 'Expand alpha' }).click()
    await expect(dialog.getByText('Alpha legacy thread')).toBeVisible()

    // Add beta without opening, then click alpha to import & open
    await dialog.getByRole('button', { name: 'Add Beta legacy thread' }).click()
    await expect(dialog.getByRole('button', { name: 'Added Beta legacy thread' })).toBeVisible()
    await dialog.getByText('Alpha legacy thread').click()

    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.locator('aside [data-current="true"]')).toContainText('Alpha legacy thread')
    await expect(page.locator('aside [data-harness-icon="codex"]')).toHaveAttribute(
      'data-variant',
      'color'
    )
    await expect(page.locator('main').getByText('Initial alpha prompt')).toBeVisible()
    await expect(page.locator('main').getByText('Restored from C:\\workspace\\alpha')).toBeVisible()

    // Inspect Turn Diff Rollup and settled Turn bar disclosure
    const diffRollup = page.locator('[data-turn-diff-rollup]')
    await expect(diffRollup).toBeVisible()
    await expect(diffRollup.getByText('1 changed file')).toBeVisible()
    await expect(diffRollup.getByText('+1').first()).toBeVisible()
    await diffRollup.getByRole('button', { name: /index\.ts/ }).click()
    await expect(diffRollup.getByText('new()')).toBeVisible()

    const settledTurnBar = page.locator('[data-turn-status="settled"]')
    await expect(settledTurnBar).toContainText('Edit index.ts')
    await settledTurnBar.click()
    await expect(
      page
        .locator('main')
        .getByRole('button', { name: /Edit index\.ts/ })
        .nth(1)
    ).toBeVisible()

    // Collapse and re-expand harness and project groups in sidebar tree
    const sidebarHarnessGroup = page.locator('aside [data-harness-group="codex"]')
    await expect(sidebarHarnessGroup).toBeVisible()
    await sidebarHarnessGroup.getByRole('button', { name: 'Collapse Codex' }).click()
    await expect(page.locator('aside').getByText('Alpha legacy thread')).toBeHidden()
    await sidebarHarnessGroup.getByRole('button', { name: 'Expand Codex' }).click()
    await sidebarHarnessGroup.getByRole('button', { name: 'Collapse alpha' }).click()
    await expect(page.locator('aside').getByText('Alpha legacy thread')).toBeHidden()
    await sidebarHarnessGroup.getByRole('button', { name: 'Expand alpha' }).click()
    await expect(page.locator('aside').getByText('Alpha legacy thread')).toBeVisible()

    // Switch directly to manually added beta session from project tree
    await page.locator('aside').getByText('Beta legacy thread').click()
    await expect(page.locator('main').getByText('Restored from C:\\workspace\\beta')).toBeVisible()
  })

  test('streams chat, updates model and security levels, and survives reload', async ({ page }) => {
    // Open new session selector dialog and pick harness + workspace
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await expect(page.getByRole('radio', { name: 'Codex' })).toBeChecked()
    const pathInput = page.getByPlaceholder('/path/to/project')
    await pathInput.fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    await expect(page.getByText('Model Alpha')).toBeVisible()

    // Switch model and security settings synced from harness
    await page.getByRole('button', { name: /Model/ }).click()
    await page.getByRole('menuitem', { name: 'Model Beta' }).click()
    await expect(page.getByRole('button', { name: /Model Beta/ })).toBeVisible()

    await page.getByRole('button', { name: /Approval/ }).click()
    await page.getByRole('menuitem', { name: 'Never' }).click()
    await page.getByRole('button', { name: /Sandbox/ }).click()
    await page.getByRole('menuitem', { name: 'Full Access' }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('Hello Shumi')
    await composer.press('Enter')

    await expect(
      page.getByText(
        'Echo: Hello Shumi | model=model-beta effort=medium approval=never sandbox=danger-full-access'
      )
    ).toBeVisible()
    await expect(page.getByText('12%')).toBeVisible()

    await page.reload()
    await expect(
      page.getByText(
        'Echo: Hello Shumi | model=model-beta effort=medium approval=never sandbox=danger-full-access'
      )
    ).toBeVisible()
  })

  test('handles approval request and user question flows', async ({ page }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await page.getByPlaceholder('/path/to/project').fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('please approve this')
    await composer.press('Enter')

    await expect(page.getByText('Run command')).toBeVisible()
    await expect(page.getByText('npm run verify')).toBeVisible()
    await page.getByRole('button', { name: 'Allow' }).click()
    await expect(page.getByText('Approval result: accept')).toBeVisible()

    await composer.fill('ask a question')
    await composer.press('Enter')

    await expect(page.getByText('Choose mode')).toBeVisible()
    await page.getByRole('button', { name: 'staging' }).click()
    await page.getByRole('button', { name: 'Submit' }).click()
    await expect(page.getByText('Question answer: env:staging')).toBeVisible()
  })

  test('steers an active turn and interrupts execution', async ({ page }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await page.getByPlaceholder('/path/to/project').fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('run slow task')
    await composer.press('Enter')

    await expect(page.getByText('working...')).toBeVisible()
    const steerInput = page.getByPlaceholder('Steer...')
    await expect(steerInput).toBeVisible()

    await steerInput.fill('focus on tests')
    await steerInput.press('Enter')
    await expect(page.getByText('[steered: focus on tests]')).toBeVisible()

    await page.getByRole('button', { name: 'Interrupt' }).click()
    await expect(page.getByText('[interrupted]')).toBeVisible()
    await expect(page.getByPlaceholder('Message...')).toBeVisible()
  })

  test('shows live thinking state with reasoning headline and keeps composer usable', async ({
    page
  }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await page.getByPlaceholder('/path/to/project').fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('please think carefully')
    await composer.press('Enter')

    // Harness-emitted user message and thinking activity event appear cleanly
    await expect(page.locator('aside [data-current="true"]')).toContainText(
      'please think carefully'
    )
    await expect(page.locator('main').getByText('please think carefully').last()).toBeVisible()
    const liveStatus = page.locator('[data-live-status="thinking"]')
    await expect(liveStatus).toBeVisible()
    await expect(liveStatus).toContainText('Thinking · Analyzing architecture')
    await expect(page.locator('main').getByText('Inspecting streaming pipeline')).toBeVisible()

    // Composer remains editable for steering while thinking
    await expect(page.getByPlaceholder('Steer...')).toBeEnabled()

    await page.getByRole('button', { name: 'Interrupt' }).click()
    await expect(liveStatus).toBeHidden()
    await expect(page.locator('main').getByRole('button', { name: /Thought/ })).toBeVisible()
  })

  test('switches active harness with color/mono provider icons and reuses saved project chips', async ({
    page
  }) => {
    const codexIcon = page.locator('aside [data-harness-icon="codex"]')
    const claudeIcon = page.locator('aside [data-harness-icon="claude-code"]')
    await expect(codexIcon).toHaveAttribute('data-variant', 'color')
    await expect(claudeIcon).toHaveAttribute('data-variant', 'mono')

    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const claudeRadio = dialog.getByRole('radio', { name: 'Claude Code' })
    await claudeRadio.click()
    await expect(claudeRadio).toBeChecked()
    await expect(dialog.locator('[data-harness-icon="claude-code"]')).toHaveAttribute(
      'data-variant',
      'color'
    )
    await expect(dialog.locator('[data-harness-icon="codex"]')).toHaveAttribute(
      'data-variant',
      'mono'
    )

    await dialog.getByPlaceholder('/path/to/project').fill('C:\\workspace\\gamma')
    await dialog.getByRole('button', { name: 'Start', exact: true }).click()

    await expect(claudeIcon).toHaveAttribute('data-variant', 'color')
    await expect(codexIcon).toHaveAttribute('data-variant', 'mono')
    await expect(page.getByText('Claude Sonnet')).toBeVisible()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('Hello Claude')
    await composer.press('Enter')
    await expect(page.getByText(/Echo: Hello Claude \| model=claude-sonnet/)).toBeVisible()

    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'gamma', exact: true })
    ).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  })

  test('stops an active session and removes it from the sidebar list', async ({ page }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await page.getByPlaceholder('/path/to/project').fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('Disposable task')
    await composer.press('Enter')
    await expect(page.getByText(/Echo: Disposable task/)).toBeVisible()

    const sessionRow = page.locator('aside [data-current="true"]')
    await expect(sessionRow).toContainText('Disposable task')
    await sessionRow.hover()
    await sessionRow.getByRole('button', { name: 'Stop session' }).click()

    const inactiveRow = page
      .locator('aside')
      .locator('div', { has: page.getByRole('button', { name: 'Disposable task' }) })
      .last()
    await inactiveRow.hover()
    await inactiveRow.getByRole('button', { name: 'Remove from list' }).click()
    await expect(page.locator('aside').getByText('Disposable task')).toBeHidden()
  })

  test('handles approval denial, question cancellation, and send failure rollback with dismissible error', async ({
    page
  }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await page.getByPlaceholder('/path/to/project').fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('please approve this')
    await composer.press('Enter')
    await page.getByRole('button', { name: 'Deny' }).click()
    await expect(page.getByText('Approval result: decline')).toBeVisible()

    await composer.fill('ask a question')
    await composer.press('Enter')
    await expect(page.getByText('Choose mode')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('Question cancelled')).toBeVisible()

    await composer.fill('trigger fail-send')
    await composer.press('Enter')
    await expect(page.getByText('Simulated harness failure')).toBeVisible()
    await expect(composer).toHaveValue('trigger fail-send')
    await expect(page.locator('main .overflow-y-auto').getByText('trigger fail-send')).toBeHidden()
    await page.getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByText('Simulated harness failure')).toBeHidden()
  })

  test('filters sessions in import dialog and renders plan checklist tool entries', async ({
    page
  }) => {
    await page.locator('aside').getByRole('button', { name: 'Import', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const filterInput = dialog.getByPlaceholder('Filter...')
    await filterInput.fill('beta')
    await expect(dialog.getByText('Beta legacy thread')).toBeVisible()
    await expect(dialog.getByText('Alpha legacy thread')).toBeHidden()
    await filterInput.fill('')
    await expect(dialog.getByText('Alpha legacy thread')).toBeVisible()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()

    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    await page.getByPlaceholder('/path/to/project').fill('C:\\workspace\\alpha')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('plan task')
    await composer.press('Enter')
    await expect(page.getByText('Plan executed successfully.')).toBeVisible()

    const settledTurnBar = page.locator('[data-turn-status="settled"]')
    await settledTurnBar.click()
    await page
      .locator('main')
      .getByRole('button', { name: /Plan \(2\/2\)/ })
      .nth(1)
      .click()
    await expect(page.getByText('Inspect codebase')).toBeVisible()
    await expect(page.getByText('Run verification')).toBeVisible()
  })
})
