-- FOTOS DE PACIENTES: isolamento por clínica no Storage.
--
-- Por quê: as 4 policies do bucket `fotos-pacientes` só checavam `bucket_id` e o papel `authenticated`.
-- Qualquer usuário logado de QUALQUER clínica podia listar, ler, sobrescrever e apagar as fotos e fichas
-- digitalizadas de pacientes de outra clínica (bastava o caminho `<id do paciente>/...`). Os buckets `logos` e
-- `divulgacao-midia` já isolam por clínica; este passa a seguir o mesmo padrão.
--
-- Como funciona: o app grava sempre em `<paciente_id>/arquivo` e `<paciente_id>/fichas/arquivo`
-- (paciente.html). A primeira pasta do caminho tem de ser o id de um paciente DA CLÍNICA de quem está logado.
-- Conferido antes de escrever (09/12/2026): os 5 arquivos existentes estão em pastas de pacientes que existem,
-- então nada fica órfão/inacessível com esta mudança.
--
-- Efeitos esperados para o uso normal: nenhum (a clínica continua vendo, enviando e apagando as próprias fotos).
-- Quem tentar mexer em foto de paciente de outra clínica (ou em pasta que não é de paciente) passa a receber erro.
-- O backup diário usa service_role, que ignora RLS: não é afetado.
--
-- Reverter (voltar ao comportamento anterior, NÃO recomendado): apagar as 4 policies "Fotos ... clinica" abaixo e recriar
--   create policy "Fotos leitura authenticated" on storage.objects for select to authenticated using (bucket_id = 'fotos-pacientes');
--   create policy "Fotos upload authenticated"  on storage.objects for insert to authenticated with check (bucket_id = 'fotos-pacientes');
--   create policy "Fotos update authenticated"  on storage.objects for update to authenticated using (bucket_id = 'fotos-pacientes');
--   create policy "Fotos delete authenticated"  on storage.objects for delete to authenticated using (bucket_id = 'fotos-pacientes');

drop policy if exists "Fotos leitura authenticated" on storage.objects;
drop policy if exists "Fotos upload authenticated"  on storage.objects;
drop policy if exists "Fotos update authenticated"  on storage.objects;
drop policy if exists "Fotos delete authenticated"  on storage.objects;
-- idempotente: permite rodar de novo
drop policy if exists "Fotos leitura clinica" on storage.objects;
drop policy if exists "Fotos upload clinica"  on storage.objects;
drop policy if exists "Fotos update clinica"  on storage.objects;
drop policy if exists "Fotos delete clinica"  on storage.objects;

-- a 1ª pasta do caminho é o id de um paciente da clínica de quem está logado?
create policy "Fotos leitura clinica" on storage.objects for select to authenticated
  using (bucket_id = 'fotos-pacientes' and exists (
    select 1 from public.pacientes p
    where p.id::text = (storage.foldername(name))[1] and p.clinica_id = public.current_clinica_id()));

create policy "Fotos upload clinica" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos-pacientes' and exists (
    select 1 from public.pacientes p
    where p.id::text = (storage.foldername(name))[1] and p.clinica_id = public.current_clinica_id()));

create policy "Fotos update clinica" on storage.objects for update to authenticated
  using (bucket_id = 'fotos-pacientes' and exists (
    select 1 from public.pacientes p
    where p.id::text = (storage.foldername(name))[1] and p.clinica_id = public.current_clinica_id()))
  with check (bucket_id = 'fotos-pacientes' and exists (
    select 1 from public.pacientes p
    where p.id::text = (storage.foldername(name))[1] and p.clinica_id = public.current_clinica_id()));

create policy "Fotos delete clinica" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos-pacientes' and exists (
    select 1 from public.pacientes p
    where p.id::text = (storage.foldername(name))[1] and p.clinica_id = public.current_clinica_id()));
