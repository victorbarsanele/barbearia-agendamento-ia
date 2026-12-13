import { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
    listarNumerosDoPacote,
    trocarNumeroNoPacote,
    type NumerosDoPacote,
    type UsoNumerado,
} from '../services/agendamentos.service';
import { atualizarUsosAnteriores } from '../services/pacoteCliente.service';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { IconButton } from './ui/IconButton';

interface NumeroPacoteModalProps {
    agendamentoId: string;
    clienteNome: string;
    servicoNome: string;
    onFechar: () => void;
    onAlterado: () => void;
}

function formatarDataCurta(isoDate: string): string {
    return new Intl.DateTimeFormat('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'America/Sao_Paulo',
    }).format(new Date(isoDate));
}

function mensagemErro(error: unknown): string {
    return error instanceof Error
        ? error.message
        : 'Não foi possível alterar o número do pacote.';
}

export function NumeroPacoteModal({
    agendamentoId,
    clienteNome,
    servicoNome,
    onFechar,
    onAlterado,
}: NumeroPacoteModalProps) {
    const [dados, setDados] = useState<NumerosDoPacote | null>(null);
    const [usosAnteriores, setUsosAnteriores] = useState(0);
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const onFecharRef = useRef(onFechar);
    const salvandoRef = useRef(false);

    useEffect(() => {
        onFecharRef.current = onFechar;
    }, [onFechar]);

    useEffect(() => {
        const focoAnterior =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
        dialogRef.current
            ?.querySelector<HTMLButtonElement>('[data-dialog-cancel]')
            ?.focus();

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !salvandoRef.current) {
                event.preventDefault();
                onFecharRef.current();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            if (focoAnterior?.isConnected) {
                focoAnterior.focus({ preventScroll: true });
            }
        };
    }, []);

    useEffect(() => {
        let ativo = true;

        listarNumerosDoPacote(agendamentoId)
            .then((resposta) => {
                if (ativo) {
                    setDados(resposta);
                    setUsosAnteriores(resposta.usosAnteriores);
                }
            })
            .catch((error: unknown) => {
                if (ativo) {
                    setErro(mensagemErro(error));
                }
            });

        return () => {
            ativo = false;
        };
    }, [agendamentoId]);

    const salvar = async (operacao: () => Promise<NumerosDoPacote>) => {
        if (salvandoRef.current) {
            return;
        }

        salvandoRef.current = true;
        setSalvando(true);
        setErro(null);

        try {
            const resposta = await operacao();
            setDados(resposta);
            setUsosAnteriores(resposta.usosAnteriores);
            onAlterado();
        } catch (error) {
            setErro(mensagemErro(error));
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    const usoAtual = dados?.usos.find((uso) => uso.id === agendamentoId);
    const saldoNovo = dados
        ? dados.quantidadeRestante + dados.usosAnteriores - usosAnteriores
        : 0;

    const renderizarNumero = (
        numero: number,
        pacote: NumerosDoPacote,
        ocupante: UsoNumerado | undefined,
    ) => {
        const externo = numero <= pacote.usosAnteriores;
        const ehEste = ocupante?.id === agendamentoId;
        let descricao = 'Livre';
        let acao: string | null = 'Mover para cá';

        if (externo) {
            descricao = 'Usado fora do sistema';
            acao = null;
        } else if (ehEste) {
            descricao = 'Este agendamento';
            acao = null;
        } else if (ocupante) {
            descricao = `${formatarDataCurta(ocupante.dataHoraInicio)}${ocupante.concluido ? ' · concluído' : ''}`;
            acao = 'Trocar';
        }

        return (
            <li
                key={numero}
                className={`flex min-h-11 items-center justify-between gap-3 rounded-[8px] border px-3 py-1.5 ${ehEste ? 'border-[var(--color-gold)] bg-[var(--color-gold-muted)]' : 'border-[var(--color-border)]'}`}
            >
                <span className="min-w-0 text-sm text-[var(--color-text-secondary)]">
                    <span className="mr-2 font-bold text-[var(--color-text-primary)]">
                        {numero}º
                    </span>
                    {descricao}
                </span>
                {acao && usoAtual && (
                    <Button
                        variant="outline"
                        className="shrink-0"
                        aria-label={`${acao}: ${numero}º uso`}
                        disabled={salvando}
                        onClick={() =>
                            void salvar(() =>
                                trocarNumeroNoPacote(agendamentoId, numero),
                            )
                        }
                    >
                        {acao}
                    </Button>
                )}
            </li>
        );
    };

    return (
        <div
            ref={dialogRef}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="numero-pacote-titulo"
        >
            <Card className="max-h-[85vh] w-full max-w-md space-y-4 overflow-y-auto p-5">
                <div>
                    <h2
                        id="numero-pacote-titulo"
                        className="text-2xl font-bold text-[var(--color-gold)]"
                        style={{ fontFamily: 'var(--font-title)' }}
                    >
                        Número no pacote
                    </h2>
                    <p className="text-sm text-[var(--color-text-secondary)]">
                        {clienteNome} · {servicoNome}
                    </p>
                </div>

                {!dados && !erro && (
                    <p
                        role="status"
                        className="text-sm text-[var(--color-text-secondary)]"
                    >
                        Carregando...
                    </p>
                )}

                {erro && (
                    <p
                        role="alert"
                        className="text-sm text-[var(--color-danger-text)]"
                    >
                        {erro}
                    </p>
                )}

                {dados && (
                    <>
                        <section className="space-y-2">
                            <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                                Trocar o número (não muda o saldo)
                            </h3>
                            <ul className="space-y-2">
                                {Array.from(
                                    { length: dados.total },
                                    (_, indice) =>
                                        renderizarNumero(
                                            indice + 1,
                                            dados,
                                            dados.usos.find(
                                                (uso) =>
                                                    uso.numeroNoPacote ===
                                                    indice + 1,
                                            ),
                                        ),
                                )}
                            </ul>
                        </section>

                        <section className="space-y-2 border-t border-white/10 pt-3">
                            <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
                                Usos feitos fora do sistema (muda o saldo)
                            </h3>
                            {dados.statusPacote === 'ATIVO' ? (
                                <>
                                    <div className="flex items-center gap-3">
                                        <IconButton
                                            ariaLabel="Diminuir usos fora do sistema"
                                            onClick={() =>
                                                setUsosAnteriores(
                                                    (valor) => valor - 1,
                                                )
                                            }
                                            disabled={
                                                salvando || usosAnteriores <= 0
                                            }
                                        >
                                            <Minus
                                                aria-hidden="true"
                                                className="h-4 w-4"
                                            />
                                        </IconButton>
                                        <output
                                            aria-label="Usos fora do sistema"
                                            className="w-8 text-center text-lg font-bold text-[var(--color-text-primary)]"
                                        >
                                            {usosAnteriores}
                                        </output>
                                        <IconButton
                                            ariaLabel="Aumentar usos fora do sistema"
                                            onClick={() =>
                                                setUsosAnteriores(
                                                    (valor) => valor + 1,
                                                )
                                            }
                                            disabled={
                                                salvando ||
                                                usosAnteriores >=
                                                    dados.total - 1 ||
                                                saldoNovo <= 0
                                            }
                                        >
                                            <Plus
                                                aria-hidden="true"
                                                className="h-4 w-4"
                                            />
                                        </IconButton>
                                    </div>
                                    <p className="text-sm text-[var(--color-text-secondary)]">
                                        {usosAnteriores === dados.usosAnteriores
                                            ? `Saldo atual: ${dados.quantidadeRestante} de ${dados.total}.`
                                            : `Saldo: de ${dados.quantidadeRestante} para ${saldoNovo}. Os números dos agendamentos serão ajustados.`}
                                    </p>
                                    {saldoNovo === 0 &&
                                        usosAnteriores !==
                                            dados.usosAnteriores && (
                                            <p className="text-sm text-[var(--color-danger-text)]">
                                                Se não sobrar saldo em nenhum
                                                serviço, o pacote será
                                                finalizado sem renovação
                                                automática.
                                            </p>
                                        )}
                                    <Button
                                        variant="primary"
                                        fullWidth
                                        disabled={
                                            salvando ||
                                            usosAnteriores ===
                                                dados.usosAnteriores
                                        }
                                        onClick={() =>
                                            void salvar(async () => {
                                                await atualizarUsosAnteriores(
                                                    dados.pacoteClienteId,
                                                    dados.servicoId,
                                                    usosAnteriores,
                                                );
                                                return listarNumerosDoPacote(
                                                    agendamentoId,
                                                );
                                            })
                                        }
                                    >
                                        {salvando ? 'Salvando...' : 'Salvar'}
                                    </Button>
                                </>
                            ) : (
                                <p className="text-sm text-[var(--color-text-secondary)]">
                                    O pacote não está ativo, então o saldo não
                                    pode ser ajustado.
                                </p>
                            )}
                        </section>
                    </>
                )}

                <Button
                    data-dialog-cancel
                    variant="ghost"
                    fullWidth
                    onClick={onFechar}
                    disabled={salvando}
                >
                    Fechar
                </Button>
            </Card>
        </div>
    );
}
