# Mapa Helpdesk

Cadastro interno de máquinas, impressoras e IDs do AnyDesk. Usa Node.js e SQLite, com um único usuário.

## Instalar no Windows Server

1. Instale o **Node.js 24 LTS** pelo instalador oficial.
2. Copie a pasta do projeto para o servidor, por exemplo `C:\mapa-anydesk`. Se o servidor não tem internet, copie também `node_modules`.
3. Para levar os cadastros atuais, **feche o sistema antigo** e copie a pasta `data` inteira. Ela não vai para o Git.
4. Abra o PowerShell **como Administrador** na pasta e execute:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\instalar-servidor.ps1 -PastaBackup D:\backups\anydesk
   ```

5. Acesse `http://IP-DO-SERVIDOR:3030`. Em uma instalação sem a pasta `data`, informe o código mostrado pelo instalador.
6. Em **Backup**, informe a pasta usada no passo 4.

O instalador cria a tarefa agendada "Mapa AnyDesk", que inicia com o Windows e religa o servidor em até 1 minuto se ele cair. Ele também libera a porta no firewall para redes de domínio e privadas. Para outra porta, use `-Porta 8080`.

O sistema usa HTTP: mantenha-o só na rede interna e não reutilize a senha dele em outros serviços.

## Atualizar

1. Execute `Disable-ScheduledTask 'Mapa AnyDesk'` e `Stop-ScheduledTask 'Mapa AnyDesk'`, nessa ordem. O instalador reativa a tarefa.
2. Substitua os arquivos, **sem mexer na pasta `data`**. Se `package-lock.json` mudou, apague `node_modules`.
3. Execute o instalador novamente, com os mesmos parâmetros.

## Backup

- Há uma cópia por dia, e as 30 mais recentes são mantidas. A restauração é feita na tela **Backup**.
- A tarefa roda como **Serviço de Rede**. Em uma pasta compartilhada, dê permissão de escrita à conta do servidor (`DOMINIO\SERVIDOR$`).
- As cópias têm os cadastros, mas não o usuário e a senha, que ficam em `data\config.json`.

## Problemas

- **Erros:** veja `data\servidor.log`.
- **Esqueci a senha:** pare o servidor (passo 1 de **Atualizar**), apague as linhas `user`, `salt` e `hash` de `data\config.json` e execute o instalador. O novo código fica em `data\codigo-primeiro-acesso.txt`.
- **Impressora "Não informa níveis":** ative o SNMP na página dela, com a comunidade `public` (somente leitura). Alguns modelos não informam tudo.
- **Impressora USB:** escolha "USB" no cadastro dela. Ela fica ligada a um PC só e não é monitorada, porque não está na rede.
- **Impressora "sem resposta":** ela não respondeu a duas tentativas de ping. Pode estar desligada, sem rede ou com o ping bloqueado. Cada impressora é verificada a cada 5 minutos, e metade delas a cada 2,5.

## Desenvolvimento

`npm start` inicia o sistema e `npm test` executa os testes em um banco temporário.

## Indicadores de impressão

- O servidor lê o contador de páginas de cada impressora a cada 5 minutos e guarda, no mesmo banco (`data\mapa.db`), quanto cada uma imprimiu por dia. O backup diário já inclui esse histórico.
- A contagem começa na primeira leitura. A semana vai de segunda a domingo.
- Cada setor é comparado com a própria média: as 4 semanas ou os 3 meses anteriores, nos mesmos dias já fechados. É preciso ter pelo menos um período anterior completo.
- As páginas contam para o setor onde a impressora está cadastrada. Cópias feitas na impressora também contam.
- Se o servidor ficar parado, as páginas são divididas entre os dias sem leitura.
- **Anomalias:** dia com mais que o dobro do normal e pelo menos 100 páginas a mais (após 7 dias de histórico); muitas páginas em uma hora (acima de 300 no início, depois 4 vezes o normal e no mínimo 150); toner ou cilindro que cai 15 pontos ou mais em 24 horas, acima do costume.
- Excluir uma impressora mantém o que ela imprimiu no total do setor. Excluir um setor apaga o histórico dele.
