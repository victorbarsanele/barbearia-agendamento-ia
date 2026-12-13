import { expect, test } from '@playwright/test';

const ID = 'agendamento-pacote';

function agendamento(numeroNoPacote: number) {
    return {
        id: ID,
        origem: 'PAINEL',
        dataHoraInicio: '2026-11-05T16:30:00.000Z',
        dataHoraFim: '2026-11-05T17:00:00.000Z',
        status: 'AGENDADO',
        pacoteClienteId: 'pacote-cliente',
        numeroNoPacote,
        totalServicoNoPacote: 3,
        loteId: null,
        concluido: false,
        ultimoLembrete: null,
        cliente: { id: 'cliente', nome: 'Cliente do pacote' },
        servicoId: 'servico',
        servico: { nome: 'Corte', duracaoMinutos: 30, preco: '50.00' },
    };
}

test('troca o número e registra uso fora do sistema no celular', async ({
    page,
}) => {
    await page.clock.install({ time: new Date('2026-11-05T15:00:00.000Z') });
    await page.setViewportSize({ width: 390, height: 844 });

    let numero = 1;
    let outro = 2;
    let usosAnteriores = 0;
    const numeros = () => ({
        agendamentoId: ID,
        pacoteClienteId: 'pacote-cliente',
        servicoId: 'servico',
        statusPacote: 'ATIVO',
        total: 3,
        usosAnteriores,
        quantidadeRestante: 3 - usosAnteriores,
        usos: [
            {
                id: ID,
                numeroNoPacote: numero,
                dataHoraInicio: '2026-11-05T16:30:00.000Z',
                concluido: false,
            },
            {
                id: 'outro',
                numeroNoPacote: outro,
                dataHoraInicio: '2026-11-19T16:30:00.000Z',
                concluido: false,
            },
        ],
    });

    await page.route('**/api/**', async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const chave = `${request.method()} ${pathname}`;

        if (chave === 'GET /api/auth/me') {
            await route.fulfill({ json: { role: 'admin' } });
        } else if (chave === 'GET /api/agendamentos') {
            await route.fulfill({ json: [agendamento(numero)] });
        } else if (chave === `GET /api/agendamentos/${ID}/numeros-pacote`) {
            await route.fulfill({ json: numeros() });
        } else if (chave === `PATCH /api/agendamentos/${ID}/numero-pacote`) {
            expect(request.postDataJSON()).toEqual({ numero: 2 });
            [numero, outro] = [2, 1];
            await route.fulfill({ json: numeros() });
        } else if (
            chave ===
            'PATCH /api/pacotes/cliente/pacote-cliente/servicos/servico/usos-anteriores'
        ) {
            expect(request.postDataJSON()).toEqual({ usosAnteriores: 1 });
            usosAnteriores = 1;
            [numero, outro] = [3, 2];
            await route.fulfill({ json: {} });
        } else {
            await route.fulfill({
                status: 404,
                json: { message: 'Rota não prevista pelo teste.' },
            });
        }
    });

    await page.goto('/');
    await page
        .getByRole('button', { name: 'Alterar número no pacote: 1º de 3' })
        .click();
    const modal = page.getByRole('dialog', { name: 'Número no pacote' });
    await expect(modal.getByText('Este agendamento')).toBeVisible();
    await page.screenshot({ path: 'test-results/numero-pacote.png' });

    await modal.getByRole('button', { name: 'Trocar: 2º uso' }).click();
    await expect(
        page.getByRole('button', {
            name: 'Alterar número no pacote: 2º de 3',
        }),
    ).toBeVisible();

    await modal
        .getByRole('button', { name: 'Aumentar usos fora do sistema' })
        .click();
    await expect(modal.getByText('Saldo: de 3 para 2.')).toBeVisible();
    await modal.getByRole('button', { name: 'Salvar' }).click();
    await expect(modal.getByText('Usado fora do sistema')).toBeVisible();
    await page.screenshot({ path: 'test-results/numero-pacote-externo.png' });

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(
        page.getByRole('button', {
            name: 'Alterar número no pacote: 3º de 3',
        }),
    ).toBeVisible();
});
