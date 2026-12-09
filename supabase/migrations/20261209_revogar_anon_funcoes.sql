-- FUNÇÕES: tira de visitantes (anon) o direito de executar funções que só fazem sentido para quem está logado
-- ou que são gatilhos. Corrige os avisos "Public Can Execute SECURITY DEFINER Function" do linter do Supabase.
--
-- Conferido antes (09/12/2026, só leitura): para cada função, quem chama no código e quais policies a usam.
--  • Saem do anon:
--      marcar_financeiro_recebido_parcial  (chamada por index.html/paciente.html já logado; sem clínica ela já recusava)
--      fin_eh_admin, fin_eh_membro, fin_membro_id  (usadas só em policies de usuário logado)
--      anamnese_pendente_para, anamnese_preenchida_recente_para  (nenhuma tela pública chama)
--      agenda_sessao_pacote, agenda_sessao_pacote_delete, financeiro_calcula_liquido  (funções de gatilho: o gatilho
--      dispara sem precisar de EXECUTE do papel que fez a gravação)
--  • FICAM com anon, de propósito (visitantes usam de verdade ou policies para anon/public chamam):
--      agenda_disponibilidade (agenda online), anamnese_obter_por_token e anamnese_enviar (link da anamnese),
--      status_clinica_publico (login), clinica_e_valida (policy de insert da agenda online),
--      current_clinica_id (77 policies com papel public a chamam; tirar do anon faria consulta anônima dar erro em vez de vazio).
--
-- Também revoga de PUBLIC (que é o que realmente concedia o acesso ao anon) e concede explicitamente a
-- authenticated e service_role, para o uso logado e as Edge Functions não dependerem do padrão.
--
-- Reverter: grant execute on function public.<nome>(<args>) to anon;   (para cada função abaixo)

revoke execute on function public.marcar_financeiro_recebido_parcial(uuid, numeric, date) from public, anon;
grant  execute on function public.marcar_financeiro_recebido_parcial(uuid, numeric, date) to authenticated, service_role;

revoke execute on function public.fin_eh_admin()  from public, anon;
grant  execute on function public.fin_eh_admin()  to authenticated, service_role;
revoke execute on function public.fin_eh_membro() from public, anon;
grant  execute on function public.fin_eh_membro() to authenticated, service_role;
revoke execute on function public.fin_membro_id() from public, anon;
grant  execute on function public.fin_membro_id() to authenticated, service_role;

revoke execute on function public.anamnese_pendente_para(uuid)            from public, anon;
grant  execute on function public.anamnese_pendente_para(uuid)            to authenticated, service_role;
revoke execute on function public.anamnese_preenchida_recente_para(uuid)  from public, anon;
grant  execute on function public.anamnese_preenchida_recente_para(uuid)  to authenticated, service_role;

-- funções de gatilho: ninguém precisa chamar pela API
revoke execute on function public.agenda_sessao_pacote()        from public, anon, authenticated;
revoke execute on function public.agenda_sessao_pacote_delete() from public, anon, authenticated;
revoke execute on function public.financeiro_calcula_liquido()  from public, anon, authenticated;
grant  execute on function public.agenda_sessao_pacote()        to service_role;
grant  execute on function public.agenda_sessao_pacote_delete() to service_role;
grant  execute on function public.financeiro_calcula_liquido()  to service_role;
