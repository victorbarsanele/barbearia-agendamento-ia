import { test, expect } from '@playwright/test';

test('menu Mais abre bottom sheet e fecha por todas as interações', async ({
    page,
}) => {
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/auth/me') {
            await route.fulfill({
                status: 200,
                json: { username: 'e2e', role: 'admin' },
            });
            return;
        }
        await route.fulfill({ status: 200, json: [] });
    });

    await page.goto('/');

    const sheet = page.getByRole('dialog', { name: 'Mais opções' });
    const abrirMais = page.getByRole('button', { name: 'Mais', exact: true });

    await expect(
        page.getByRole('button', { name: 'Sair', exact: true }),
    ).toHaveCount(0);
    await abrirMais.click();
    await expect(sheet).toBeVisible();
    await expect(
        sheet.getByRole('button', { name: 'Serviços', exact: true }),
    ).toBeVisible();
    await expect(
        sheet.getByRole('button', { name: 'Pacotes', exact: true }),
    ).toBeVisible();
    await expect(
        sheet.getByRole('button', { name: 'Bloqueios', exact: true }),
    ).toBeVisible();
    await expect(
        sheet.getByRole('button', { name: 'Horários', exact: true }),
    ).toBeVisible();
    await expect(
        sheet.getByRole('button', {
            name: 'Horizonte da agenda',
            exact: true,
        }),
    ).toBeVisible();
    await expect(
        sheet.getByRole('button', {
            name: 'Números ignorados',
            exact: true,
        }),
    ).toBeVisible();
    const itensMenu = sheet.locator('div.space-y-2 > button');
    await expect(itensMenu).toHaveCount(8);
    await expect(itensMenu.nth(3)).toContainText('Horários');
    await expect(itensMenu.nth(4)).toContainText('Horizonte da agenda');
    await expect(itensMenu.nth(5)).toContainText('Fila de espera');
    await expect(itensMenu.nth(6)).toContainText('Números ignorados');
    await expect(itensMenu.nth(7)).toContainText('Relatórios');
    await expect(
        sheet.getByRole('button', { name: 'Sair', exact: true }),
    ).toBeVisible();

    await sheet.getByRole('button', { name: 'Fechar menu Mais' }).click();
    await expect(sheet).toBeHidden();

    await abrirMais.click();
    await page
        .getByTestId('mais-overlay')
        .click({ position: { x: 10, y: 10 } });
    await expect(sheet).toBeHidden();

    await abrirMais.click();
    const handle = sheet.getByRole('button', { name: 'Arrastar para fechar' });
    const handleBox = await handle.boundingBox();
    expect(handleBox).not.toBeNull();
    if (!handleBox) {
        throw new Error('Handle do bottom sheet não encontrado');
    }
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 100);
    await page.mouse.up();
    await expect(sheet).toBeHidden();

    await abrirMais.click();
    await sheet.getByRole('button', { name: 'Horários', exact: true }).click();
    await expect(page).toHaveURL(/horarios/);

    await abrirMais.click();
    await sheet
        .getByRole('button', { name: 'Números ignorados', exact: true })
        .click();
    await expect(page).toHaveURL(/numeros-ignorados/);
});

test('BottomNav aparece em Bloqueios e Horários', async ({ page }) => {
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/auth/me') {
            await route.fulfill({
                status: 200,
                json: { username: 'e2e', role: 'admin' },
            });
            return;
        }
        await route.fulfill({ status: 200, json: [] });
    });

    for (const rota of ['/bloqueios', '/horarios']) {
        await page.goto(rota);
        await expect(
            page.getByRole('navigation', { name: 'Navegação principal' }),
        ).toBeVisible();
        await expect(
            page.getByRole('link', { name: 'Agenda', exact: true }),
        ).toBeVisible();
        await expect(
            page.getByRole('button', { name: 'Mais', exact: true }),
        ).toBeVisible();
    }
});
