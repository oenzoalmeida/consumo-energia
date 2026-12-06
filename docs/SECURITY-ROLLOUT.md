# Registro de segurança e rollout

## Credencial de banco do runtime (06/12/2026)

- O backend de produção passou a usar uma credencial de runtime própria, com privilégios mínimos: SELECT, INSERT, UPDATE e DELETE nas tabelas da aplicação, mais uso das sequences, sem direitos de DDL.
- A credencial dona do schema fica reservada para migrações e backups.
- A senha do runtime existe apenas no cofre de senhas e na variável de Produção da Vercel (marcada como sensível), nunca em repositório, log ou captura de tela.
- A troca foi validada em deployment staged com consulta ao banco e só depois promovida.
- Rollback: restaurar a variável anterior e promover o deployment anterior.
