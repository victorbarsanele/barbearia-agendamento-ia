import { expect, test, type Page } from '@playwright/test';

const entrada = {
    id: 'en1',
    data: '2026-11-05',
    periodo: 'TARDE',
    nomeCliente: 'Ana Souza',
    telefone: '5511999999999',
    servico: 'Corte clássico',
    criadoEm: '2026-11-01T12:00:00.000Z',
    oferta: {
        inicio: '2026-11-05T17:00:00.000Z',
        expiraEm: '2026-11-05T15:30:00.000Z',
    },
};
const agendamento = {
    id: 'ag1',
    origem: 'PAINEL',
    dataHoraInicio: '2026-11-05T16:30:00.000Z',
    dataHoraFim: '2026-11-05T17:00:00.000Z',
    status: 'AGENDADO',
    pacoteClienteId: null,
    numeroNoPacote: null,
    totalServicoNoPacote: null,
    loteId: null,
    concluido: false,
    ultimoLembrete: null,
    cliente: { id: 'cli1', nome: 'Bruno Lima', telefone: '11999990000' },
    servico: {
        id: 'corte',
        nome: 'Corte clássico',
        duracaoMinutos: 30,
        preco: '50.00',
    },
};

async function mockApi(page: Page, fila: unknown[] | null) {
    const escritas: { url: string; body: unknown }[] = [];
    await page.clock.install({ time: new Date('2026-11-05T15:00:00.000Z') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/**', async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        if (request.method() === 'DELETE') {
            escritas.push({ url: pathname, body: request.postDataJSON() });
            if (pathname.startsWith('/api/fila-espera/')) {
                await route.fulfill({ status: 204 });
                return;
            }
            await route.fulfill({ status: 200, json: agendamento });
            return;
        }
        if (request.method() === 'PUT') {
            escritas.push({ url: pathname, body: request.postDataJSON() });
            await route.fulfill({ status: 200, json: agendamento });
            return;
        }
        if (pathname === '/api/agendamentos/ag1') {
            await route.fulfill({ status: 200, json: agendamento });
            return;
        }
        if (pathname === '/api/servicos') {
            await route.fulfill({ status: 200, json: [agendamento.servico] });
            return;
        }
        if (pathname === '/api/auth/me') {
            await route.fulfill({ status: 200, json: { role: 'admin' } });
        } else if (pathname === '/api/agendamentos') {
            await route.fulfill({ status: 200, json: [agendamento] });
        } else if (pathname === '/api/fila-espera' && fila) {
            await route.fulfill({ status: 200, json: fila });
        } else {
            await route.fulfill({ status: 404, json: { message: 'Erro' } });
        }
    });
    return escritas;
}

async function abrirCancelamento(page: Page) {
    await page.goto('/');
    await page.getByRole('button', { name: /cancelar/i }).first().click();
    await expect(page.getByText('Confirmar cancelamento')).toBeVisible();
}

test('lista a fila por dia e remove um cliente', async ({ page }) => {
    const escritas = await mockApi(page, [entrada]);
    await page.goto('/fila-espera');

    const item = page.getByTestId('fila-espera-item');
    await expect(item).toContainText('Ana Souza');
    await expect(item).toContainText('Corte clássico, tarde');
    await expect(item).toContainText('Vaga das 14:00 oferecida');
    await expect(
        page.getByRole('heading', { name: 'Quinta-feira, 05/11' }),
    ).toBeVisible();

    await item.getByRole('button', { name: 'Remover Ana Souza' }).click();
    await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Remover', exact: true })
        .click();
    await expect(item).toHaveCount(0);
    await expect(page.getByText('Ninguém na fila.')).toBeVisible();
    expect(escritas[0]!.url).toBe('/api/fila-espera/en1');
});

test('ao cancelar, a oferta à fila começa desmarcada', async ({ page }) => {
    const escritas = await mockApi(page, [entrada]);
    await abrirCancelamento(page);
    const opcao = page.getByRole('checkbox', {
        name: 'Oferecer à fila de espera (1)',
    });
    await expect(opcao).not.toBeChecked();
    await page.getByRole('button', { name: 'Sim, cancelar' }).click();
    await expect.poll(() => escritas.length).toBe(1);
    expect(escritas[0]!.body).not.toHaveProperty('oferecerFila');

    await abrirCancelamento(page);
    await page.getByText('Oferecer à fila de espera (1)').click();
    await expect(opcao).toBeChecked();
    await page.getByRole('button', { name: 'Sim, cancelar' }).click();
    await expect.poll(() => escritas.length).toBe(2);
    expect(escritas[1]!.body).toMatchObject({ oferecerFila: true });
});

for (const [caso, fila] of [
    ['sem ninguém no dia', [{ ...entrada, data: '2026-11-06' }]],
    ['se a consulta falhar', null],
] as const) {
    test(`a opção não aparece ${caso}`, async ({ page }) => {
        await mockApi(page, fila ? [...fila] : null);
        await abrirCancelamento(page);
        await expect(
            page.getByText('Oferecer à fila de espera'),
        ).toHaveCount(0);
    });
}

test('na remarcação, a opção só aparece ao mudar o horário', async ({
    page,
}) => {
    const escritas = await mockApi(page, [entrada]);
    await page.goto('/editar/ag1');
    await expect(page.getByText(/^Atual:/)).toBeVisible();
    const opcao = page.getByText('Oferecer o horário antigo à fila');
    await expect(opcao).toHaveCount(0);

    await page.locator('.date-time-picker-scrollbar-hidden').nth(0).hover();
    await page.mouse.wheel(0, 44);
    await expect(page.getByText(/^Novo:/)).toBeVisible();
    await opcao.click();
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect.poll(() => escritas.length).toBe(1);
    expect(escritas[0]!.body).toMatchObject({ oferecerFila: true });
});

test('menu Mais cabe em tela baixa', async ({ page }) => {
    await mockApi(page, []);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Mais', exact: true }).click();
    const caixa = await page.getByRole('dialog').boundingBox();
    expect(caixa!.y).toBeGreaterThanOrEqual(0);
    await page.getByRole('button', { name: 'Sair', exact: true }).click();
});
