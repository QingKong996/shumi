import { expect, test } from '@playwright/test'

test.describe('Pi CLI E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.evaluate(() => {
      localStorage.clear()
      sessionStorage.clear()
    })
    await page.reload()
  })

  test('discovers and resumes a real Pi JSONL session from disk with edit diff rollup', async ({
    page
  }) => {
    const piIcon = page.locator('aside [data-harness-icon="pi"]')
    await expect(piIcon).toBeVisible()

    await page.locator('aside').getByRole('button', { name: 'Import', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const piGroup = dialog.locator('[data-import-harness-group="pi"]')
    await expect(piGroup).toBeVisible()
    await expect(piGroup.getByText('Pi disk session')).toBeVisible()

    await piGroup.getByText('Pi disk session').click()
    await expect(dialog).toBeHidden()

    await expect(page.locator('aside [data-current="true"]')).toContainText('Pi disk session')
    await expect(page.locator('main').getByText('Audit Pi CLI adapter')).toBeVisible()
    await expect(page.locator('main').getByText('Restored Pi session from disk')).toBeVisible()

    const diffRollup = page.locator('[data-turn-diff-rollup]')
    await expect(diffRollup).toBeVisible()
    await expect(diffRollup.getByText('1 changed file')).toBeVisible()
    await diffRollup.getByRole('button', { name: /pi-history\.ts/ }).click()
    await expect(diffRollup.getByText('const newPi = 2')).toBeVisible()
  })

  test('starts a Pi session, syncs model/effort/steering over RPC, streams edit diff, and survives reload', async ({
    page
  }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('radio', { name: 'Pi' }).click()
    await dialog.getByPlaceholder('/path/to/project').fill(process.cwd())
    await dialog.getByRole('button', { name: 'Start', exact: true }).click()

    await expect(page.getByRole('button', { name: /DeepSeek V4 Pro/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Effort\s+high/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Steering\s+One at a time/ })).toBeVisible()

    await page.getByRole('button', { name: /Model/ }).click()
    await page.getByRole('menuitem', { name: 'DeepSeek V4.1 Flash' }).click()
    await expect(page.getByRole('button', { name: /DeepSeek V4\.1 Flash/ })).toBeVisible()

    await page.getByRole('button', { name: /Effort/ }).click()
    await page.getByRole('menuitem', { name: 'low' }).click()

    await page.getByRole('button', { name: /Steering/ }).click()
    await page.getByRole('menuitem', { name: 'All' }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('Run Pi check')
    await composer.press('Enter')

    const expectedReply =
      'Pi reply: Run Pi check | model=deepseek/deepseek-flash effort=low steering=all'
    await expect(page.locator('main').getByText(expectedReply)).toBeVisible()

    const diffRollup = page.locator('[data-turn-diff-rollup]')
    await expect(diffRollup).toBeVisible()
    await diffRollup.getByRole('button', { name: /pi-demo\.ts/ }).click()
    await expect(diffRollup.getByText('export const v = 2')).toBeVisible()

    await page.reload()
    await expect(page.locator('main').getByText(expectedReply)).toBeVisible()
  })

  test('bridges Pi extension UI confirm/editor dialogs and steers/interrupts an active RPC turn', async ({
    page
  }) => {
    await page.locator('aside').getByRole('button', { name: 'New', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('radio', { name: 'Pi' }).click()
    await dialog.getByPlaceholder('/path/to/project').fill(process.cwd())
    await dialog.getByRole('button', { name: 'Start', exact: true }).click()

    const composer = page.getByPlaceholder('Message...')
    await composer.fill('trigger pi-ui')
    await composer.press('Enter')

    await expect(page.getByText('Apply Pi extension change?')).toBeVisible()
    await expect(page.getByText('Confirm modifying config.ts')).toBeVisible()
    await page.getByRole('button', { name: 'Confirm', exact: true }).click()

    await expect(page.getByText('Edit Pi commit note').first()).toBeVisible()
    const editorTextarea = page.locator('main textarea').first()
    await expect(editorTextarea).toHaveValue('initial draft\nline 2')
    await editorTextarea.fill('final note\nverified')
    await page.getByRole('button', { name: 'Submit', exact: true }).click()

    await expect(
      page.locator('main').getByText('Pi UI done: confirmed=true note=final note / verified')
    ).toBeVisible()

    await composer.fill('run pi-slow')
    await composer.press('Enter')
    await expect(page.locator('main').getByText('pi working...')).toBeVisible()

    const steerInput = page.getByPlaceholder('Steer...')
    await expect(steerInput).toBeVisible()
    await steerInput.fill('focus on Pi')
    await steerInput.press('Enter')
    await expect(page.locator('main').getByText('[pi-steered: focus on Pi]')).toBeVisible()

    await page.getByRole('button', { name: 'Interrupt' }).click()
    await expect(page.locator('main').getByText('[pi-aborted]')).toBeVisible()
    await expect(page.getByPlaceholder('Message...')).toBeVisible()
  })
})
