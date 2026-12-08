# Caixa do Posto — Controle Diário de Pista & Caixa Geral

Sistema local (100% offline) desenvolvido para conferência diária de caixas de frentistas e prestação de contas do caixa geral do gerente de posto de combustível.

## Funcionalidades

- **Grade dos Frentistas ("Espinha Dorsal"):** 1 fechamento único por data e 1 único caixa por frentista no dia, com destaque de **Falta**, **Sobra** ou **Bateu**, atalhos **Ontem / Hoje**, contador de progresso do dia e filtro visual por turno (`Manhã`, `Tarde`, `Intermediário`).
- **Impressão em Folha A4:** divide a folha A4 inteira em quadrados iguais (`2×4` para 8 caixas, `3×3` automático quando ativar o 9º frentista, ou `2×5`) com rodapé opcional do Resumo Oficial.
- **Caixa Geral do Gerente:** contagem física de **cédulas** e **moedas** (com ícones das cédulas e moedas brasileiras), malotes lacrados, **Fundo de Troco**, resumo oficial (`Dinheiro`, `Moedas`, `Despesas`, `Falta de Caixa`, `Caixa Físico`, `Caixa Sistema`) e botão de 1 clique para copiar o resumo para WhatsApp/Zimbra.
- **Faltas a Cobrar:** transfere faltas dos frentistas direto para a lista de cobrança (com nome, data e motivo) somando no Caixa Geral até a quitação no pagamento.
- **Despesas (Fluxo Zimbra → Financeiro):** despesas pagas direto do caixa continuam contabilizando automaticamente até o financeiro dar baixa e arquivar a NF.
- **Central Pix/CNPJ (QRLinx) & Premmia (Troca de Moedas):** marcador fixo do último Pix do WhatsApp lançado no EMSYS, controle nos 3 status do Pix/CNPJ e acompanhamento das Trocas de Moedas de Premmia.
- **Histórico, Extrato por Frentista & Equipe:** extrato imprimível por colaborador, fechamentos anteriores, cadastro dinâmico da equipe (incluindo status *Em treinamento*) e backup em 1 clique do banco SQLite.
- **Atualização Automática via GitHub:** ao abrir o programa (ou clicando em **Atualizar** no menu lateral), ele verifica automaticamente se existe uma versão mais nova no repositório público, faz backup automático de `data/caixa_posto.db` em `data/backups/`, aplica o código atualizado (preservando 100% dos seus dados) e reinicia na mesma janela — sem precisar de Git instalado no Windows.

## Como executar no Windows (sem janela preta do CMD)

- Requisito: apenas **Python 3** instalado (nenhum pacote externo necessário).
- Dê um duplo clique em **`Abrir_CaixaPosto.vbs`** (ou em `Iniciar_CaixaPosto.bat`).
- O aplicativo abre automaticamente em janela própria (Edge/Chrome em modo app), sem console no fundo.
- Para encerrar o servidor em segundo plano, clique em **Encerrar Programa** no canto inferior esquerdo.

## Como executar no Linux / macOS

```bash
./Iniciar_CaixaPosto.sh
```

## Dados e Backup

Os dados ficam salvos localmente em `data/caixa_posto.db` (ignorado no `.gitignore` por segurança). Use o botão **Baixar Backup (.db)** no menu lateral para salvar cópias de segurança.
