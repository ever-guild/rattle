const unit = (id, issue, mode, packageName, testName, testPath, options = {}) => ({
    id, issue, mode, package: packageName, kind: 'unit', filter: testName, testPath,
    args: ['test', '--locked', '-p', packageName, '--lib', testName, '--', '--show-output', '--exact'],
    ...options
})

const integration = (id, issue, mode, packageName, target, testName, testPath, options = {}) => ({
    id, issue, mode, package: packageName, kind: 'integration', target, filter: testName, testPath,
    args: ['test', '--locked', '-p', packageName, '--test', target, testName, '--', '--show-output', '--exact'],
    ...options
})

export const cases = [
    {
        issue: 94, record: 'C125', requiredReferences: ['crates/antt-elab/src/tests/carried/record.rs'],
        modes: [
            { id: 'host_entry', selections: ['94-entry'] },
            { id: 'host_plugin', selections: ['94-plugin'] },
            { id: 'linked_steps', selections: ['94-helper', '94-linked-refusal', '94-clean-retry'] }
        ]
    },
    {
        issue: 95, record: 'E291', requiredReferences: [
            'crates/antt-elab/tests/unreadable_module_paths.rs', 'crates/antt/tests/cli_out_of_sight.rs'
        ],
        modes: [
            { id: 'cli_source_file', selections: ['95-closed-folder', '95-symlink-loop', '95-bad-header', '95-bad-body', '95-missing-link', '95-file-mount', '95-file-header', '95-second-file'] },
            { id: 'cli_project_or_folder', selections: ['95-entry-points'] },
            { id: 'cli_interfaces_trusted', selections: ['95-trusted-interface'] },
            { id: 'cli_recheck_links', selections: ['95-linked-interface'] }
        ]
    },
    {
        issue: 96, record: 'C93', requiredReferences: ['crates/antt-elab/src/tests/carried/linked.rs'],
        modes: [
            { id: 'cli_project_or_folder', selections: ['96-project-edit'] },
            { id: 'cli_interfaces_trusted', selections: ['96-trusted-generation'] },
            { id: 'cli_recheck_links', selections: ['96-stale-axiom', '96-deleted-source', '96-new-alternative', '96-project-config', '96-symlink-retarget', '96-rebuild', '96-missing-generation', '96-copied-records', '96-native-extension'] },
            { id: 'host_entry', selections: ['96-publication'] },
            { id: 'linked_steps', selections: ['96-host-suffix', '96-first-writer', '96-empty', '96-alias', '96-writer', '96-live-lower-race'] }
        ]
    },
    {
        issue: 97, record: 'C104', supporting: ['97-raw-reads', '97-public-child'], requiredReferences: ['crates/antt-elab/src/tests/axioms.rs'],
        modes: [
            { id: 'cli_project_or_folder', selections: ['97-cli-facade', '97-root-paths', '97-private', '97-private-used', '97-builtin', '97-membership', '97-arguments', '97-sibling', '97-stop', '97-forwarded-cache'] },
            { id: 'host_entry', selections: ['97-host-alias', '97-entry', '97-host-names'] },
            { id: 'linked_steps', selections: ['97-forwarded-edit', '97-forward-host', '97-carried', '97-mount'] }
        ]
    },
    {
        issue: 98, record: 'C116', requiredReferences: ['crates/antt-elab/src/tests/axioms.rs'],
        modes: [
            { id: 'cli_source_file', selections: ['98-file-export', '98-structural', '98-transitive-body', '98-inferred-instance', '98-tactic-output', '98-core-pin'] },
            { id: 'cli_project_or_folder', selections: ['98-cli-manifest', '98-strict-source', '98-builtins'] },
            { id: 'cli_interfaces_trusted', selections: ['98-trusted'] },
            { id: 'cli_recheck_links', selections: ['98-links'] },
            { id: 'host_entry', selections: ['98-entry', '98-host-stack', '98-entry-mode', '98-project-boundary'] },
            { id: 'host_plugin', selections: ['98-plugin', '98-host-mode', '98-unused-plugin'] },
            { id: 'linked_steps', selections: ['98-warm', '98-import-order', '98-import-order-instance', '98-native-profile'] }
        ]
    },
    {
        issue: 99, record: 'E273', requiredReferences: ['crates/antt-elab/src/tests/plugin.rs'],
        modes: [
            { id: 'host_entry', selections: ['99-host-accept', '99-host-refuse'] },
            { id: 'host_plugin', selections: ['99-required-set', '99-resolver'] }
        ]
    },
    {
        issue: 100, record: 'C117', requiredReferences: ['crates/antt-elab/src/tests/plugin_looks.rs'],
        modes: [
            { id: 'host_entry', selections: ['100-entry'] },
            { id: 'host_plugin', selections: ['100-cycle', '100-required-cycle', '100-missing-fallback', '100-routes'] }
        ]
    },
    {
        issue: 101, record: 'E280', supporting: ['101-related-glob', '101-related-rooted', '101-related-constructor', '101-constructor-control', '101-mount-refusal', '101-mount-instance', '101-mount-control'], requiredReferences: [
            'crates/antt-elab/tests/conflicting_import_fixities.rs',
            'crates/antt-elab/tests/mutual_block_fixities.rs',
            'crates/antt-elab/tests/qualified_operators_behind_package.rs',
            'crates/antt/tests/cli_fmt_operators.rs',
            'crates/antt-elab/tests/covered_module_operator.rs',
            'crates/antt-elab/tests/record_and_applied_module.rs',
            'crates/antt-elab/tests/use_through_type_name.rs',
            'crates/antt-elab/tests/glob_row_named_like_library.rs',
            'crates/antt-elab/tests/mounted_behind_applied_module.rs'
        ],
        modes: [
            { id: 'cli_source_file', selections: ['101-header-conflict', '101-glob-conflict', '101-late-conflict', '101-conflict-control', '101-local-control', '101-mutual-conflict', '101-mutual-control', '101-package-keyword', '101-package-format', '101-cli-format', '101-hidden-operator', '101-hidden-axiom-identity', '101-e269-covered-module', '101-e269-identity', '101-e190-header-order', '101-e190-body-order'] },
            { id: 'cli_project_or_folder', selections: ['101-project'] },
            { id: 'cli_interfaces_trusted', selections: ['101-interfaces'] },
            { id: 'host_entry', selections: ['101-host-entry'] },
            { id: 'host_plugin', selections: ['101-host-plugin'] }
        ]
    }
]

export const selections = [
    unit('94-entry', 94, 'host_entry', 'antt-elab', 'tests::carried::linked::retirement::an_entry_refuses_old_parts_then_opens_after_retry', 'crates/antt-elab/src/tests/carried/linked/retirement.rs', { platform: 'unix', requiresUnprivileged: true }),
    unit('94-plugin', 94, 'host_plugin', 'antt-elab', 'tests::carried::linked::retirement::a_plugin_refuses_old_parts_then_publishes_the_edited_module', 'crates/antt-elab/src/tests/carried/linked/retirement.rs', { platform: 'unix', requiresUnprivileged: true }),
    unit('94-helper', 94, 'linked_steps', 'antt-elab', 'session::below::tests::remove_the_parts_refuses_unremovable_parts_and_ignores_missing_dirs', 'crates/antt-elab/src/session/below.rs'),
    unit('94-linked-refusal', 94, 'linked_steps', 'antt-elab', 'tests::carried::linked::a_check_is_refused_if_old_parts_cannot_be_removed', 'crates/antt-elab/src/tests/carried/linked.rs'),
    unit('94-clean-retry', 94, 'linked_steps', 'antt-elab', 'tests::carried::record::remove_the_parts_refuses_a_locked_step_and_a_retry_matches_a_fresh_build', 'crates/antt-elab/src/tests/carried/record.rs', { platform: 'unix', requiresUnprivileged: true }),

    integration('95-closed-folder', 95, 'cli_source_file', 'antt-elab', 'unreadable_module_paths', 'closed_folder_refuses_second_file_mount_and_leftover_interface', 'crates/antt-elab/tests/unreadable_module_paths.rs', { platform: 'unix', requiresUnprivileged: true }),
    integration('95-symlink-loop', 95, 'cli_source_file', 'antt-elab', 'unreadable_module_paths', 'symlink_loop_refuses_mount', 'crates/antt-elab/tests/unreadable_module_paths.rs', { platform: 'unix' }),
    integration('95-bad-header', 95, 'cli_source_file', 'antt-elab', 'unreadable_module_paths', 'mount_below_unparseable_header_is_refused', 'crates/antt-elab/tests/unreadable_module_paths.rs'),
    integration('95-bad-body', 95, 'cli_source_file', 'antt-elab', 'unreadable_module_paths', 'mount_over_a_block_of_a_module_whose_body_does_not_parse_is_refused', 'crates/antt-elab/tests/unreadable_module_paths.rs', { platform: 'unix' }),
    integration('95-missing-link', 95, 'cli_source_file', 'antt-elab', 'unreadable_module_paths', 'outside_dependencies_ignores_vanished_links', 'crates/antt-elab/tests/unreadable_module_paths.rs', { platform: 'unix' }),
    integration('95-file-mount', 95, 'cli_source_file', 'antt', 'cli_out_of_sight', 'no_library_is_mounted_where_a_text_may_lie_out_of_sight', 'crates/antt/tests/cli_out_of_sight.rs', { platform: 'unix', requiresUnprivileged: true }),
    integration('95-file-header', 95, 'cli_source_file', 'antt', 'cli_out_of_sight', 'no_library_is_mounted_below_a_header_that_does_not_parse', 'crates/antt/tests/cli_out_of_sight.rs', { platform: 'unix' }),
    integration('95-second-file', 95, 'cli_source_file', 'antt', 'cli_out_of_sight', 'a_second_file_that_may_lie_out_of_sight_is_told', 'crates/antt/tests/cli_out_of_sight.rs', { platform: 'unix', requiresUnprivileged: true }),
    integration('95-entry-points', 95, 'cli_project_or_folder', 'antt', 'cli_out_of_sight', 'the_same_mount_is_checked_at_every_entry_point', 'crates/antt/tests/cli_out_of_sight.rs', { platform: 'unix' }),
    integration('95-trusted-interface', 95, 'cli_interfaces_trusted', 'antt', 'cli_out_of_sight', 'no_interface_stands_for_a_text_that_may_lie_out_of_sight', 'crates/antt/tests/cli_out_of_sight.rs', { platform: 'unix', requiresUnprivileged: true }),
    integration('95-linked-interface', 95, 'cli_recheck_links', 'antt', 'cli_interface', 'no_record_stands_for_a_text_that_is_there_and_cannot_be_read', 'crates/antt/tests/cli_interface.rs'),

    integration('96-trusted-generation', 96, 'cli_interfaces_trusted', 'antt', 'cli_interface', 'linked_inputs::c93_trusted_interface_invalidates_a_cached_caller_when_generation_changes', 'crates/antt/tests/cli_interface.rs', { platform: 'unix' }),
    integration('96-missing-generation', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_inputs::c93_link_refuses_a_truncated_or_missing_generation_and_recovers', 'crates/antt/tests/cli_interface.rs', { platform: 'unix' }),
    integration('96-project-edit', 96, 'cli_project_or_folder', 'antt', 'cli_project_file_edits', 'a_check_over_the_cache_says_what_a_fresh_one_says_after_something_leaves_the_project_file', 'crates/antt/tests/cli_project_file_edits.rs'),
    integration('96-stale-axiom', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'a_stale_axiom_step_is_refused_until_its_source_is_rebuilt', 'crates/antt/tests/cli_interface.rs'),
    integration('96-deleted-source', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_inputs::c93_link_refuses_a_deleted_selected_source_and_recovers_when_restored', 'crates/antt/tests/cli_interface.rs'),
    integration('96-new-alternative', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_inputs::c93_link_refuses_a_new_alternative_source_and_recovers_when_removed', 'crates/antt/tests/cli_interface.rs'),
    integration('96-project-config', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_inputs::c93_link_refuses_a_project_config_only_change_and_recovers_when_restored', 'crates/antt/tests/cli_interface.rs'),
    integration('96-symlink-retarget', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_inputs::c93_link_refuses_a_symlink_retarget_even_when_source_bytes_match', 'crates/antt/tests/cli_interface.rs'),
    unit('96-publication', 96, 'host_entry', 'antt-elab', 'tests::carried::linked::generation::public_check_with_and_entry_refuse_a_generation_changed_during_open', 'crates/antt-elab/src/tests/carried/linked/generation.rs'),
    unit('96-first-writer', 96, 'linked_steps', 'antt-elab', 'tests::carried::linked::generation::the_first_plain_step_holds_the_cache_until_it_has_written_its_parts', 'crates/antt-elab/src/tests/carried/linked/generation.rs'),
    unit('96-empty', 96, 'linked_steps', 'antt-elab', 'tests::carried::linked::generation::an_absent_lower_cache_cannot_turn_into_a_step_during_a_check', 'crates/antt-elab/src/tests/carried/linked/generation.rs'),
    unit('96-writer', 96, 'linked_steps', 'antt-elab', 'tests::carried::linked::generation::a_writer_follows_the_locked_directory_while_its_name_moves', 'crates/antt-elab/src/tests/carried/linked/generation.rs', { platform: 'linux' }),
    unit('96-live-lower-race', 96, 'linked_steps', 'antt-elab', 'tests::carried::linked::a_linked_check_is_refused_if_a_lower_step_runs_meanwhile_or_it_hands_on_plain_parts', 'crates/antt-elab/src/tests/carried/linked.rs'),
    integration('96-copied-records', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'copied_records_do_not_validate_another_tree', 'crates/antt/tests/cli_interface.rs'),
    integration('96-native-extension', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_inputs::c93_link_refuses_a_native_extension_only_change_until_rebuilt', 'crates/antt/tests/cli_interface.rs', { platform: 'unix' }),
    unit('96-alias', 96, 'linked_steps', 'antt-elab', 'tests::carried::linked::generation::a_retained_lock_reads_one_generation_through_a_moving_alias', 'crates/antt-elab/src/tests/carried/linked/generation.rs', { platform: 'linux' }),
    integration('96-rebuild', 96, 'cli_recheck_links', 'antt', 'cli_interface', 'linked_assumptions_match_source_reuse_and_isolated_rebuild', 'crates/antt/tests/cli_interface.rs'),
    unit('96-host-suffix', 96, 'linked_steps', 'antt-elab', 'tests::carried::linked::a_host_sum_with_a_shared_suffix_cannot_link_different_lower_generations', 'crates/antt-elab/src/tests/carried/linked.rs'),

    integration('97-root-paths', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_selected_root_reports_only_public_child_axioms_through_aliases_and_a_diamond', 'crates/antt/tests/cli_axioms.rs'),
    unit('97-host-alias', 97, 'host_entry', 'antt-elab', 'tests::axioms::check_with_refuses_an_unopened_public_child_through_an_alias', 'crates/antt-elab/src/tests/axioms.rs'),
    unit('97-host-names', 97, 'host_entry', 'antt-elab', 'tests::axioms::direct_hosts_and_progress_agree_on_public_children', 'crates/antt-elab/src/tests/axioms.rs'),
    unit('97-entry', 97, 'host_entry', 'antt-elab', 'tests::axioms::an_entry_reports_a_facades_public_axioms_apart_from_the_host', 'crates/antt-elab/src/tests/axioms.rs'),
    integration('97-carried', 97, 'linked_steps', 'antt', 'cli_axioms', 'a_facade_interface_requires_the_public_child_of_a_carried_module', 'crates/antt/tests/cli_axioms.rs'),
    unit('97-mount', 97, 'linked_steps', 'antt-elab', 'tests::carried::shown::a_mounted_namespace_reports_a_public_child_axiom_by_its_actual_name', 'crates/antt-elab/src/tests/carried/shown.rs'),
    unit('97-forward-host', 97, 'linked_steps', 'antt-elab', 'tests::axioms::reexported_module_axiom_is_not_accepted_through_facade', 'crates/antt-elab/src/tests/axioms.rs'),
    integration('97-cli-facade', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_facade_requires_the_same_pin_on_every_run', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-forwarded-edit', 97, 'linked_steps', 'antt', 'cli_axioms', 'a_change_only_to_the_forwarded_child_updates_project_subfolder_and_file_reports', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-private', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_forwarded_public_child_excludes_private_axioms_that_no_export_uses', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-private-used', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_forwarded_public_child_keeps_private_axioms_used_by_exported_declarations', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-builtin', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_forwarded_child_counts_built_in_axioms_without_a_local_axiom', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-arguments', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_forwarded_child_keeps_the_argument_of_an_applied_item_or_module', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-sibling', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'public_children_pass_on_axioms_in_applied_arguments', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-stop', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_cached_facade_reports_a_stop_in_its_public_child', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-forwarded-cache', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_cached_child_keeps_the_axioms_of_a_module_it_forwards_by_name', 'crates/antt/tests/cli_axioms.rs'),
    integration('97-membership', 97, 'cli_project_or_folder', 'antt', 'cli_axioms', 'a_changed_forwarded_child_membership_invalidates_the_warm_host_check', 'crates/antt/tests/cli_axioms.rs'),

    integration('98-strict-source', 98, 'cli_project_or_folder', 'antt', 'cli_axiom_policy', 'name_only_cli_and_project_grants_need_development_mode_and_cannot_override_a_pin', 'crates/antt/tests/cli_axiom_policy.rs'),
    integration('98-builtins', 98, 'cli_project_or_folder', 'antt', 'cli_axiom_policy', 'each_builtin_axiom_is_admitted_only_when_its_name_is_explicit', 'crates/antt/tests/cli_axiom_policy.rs'),
    unit('98-entry-mode', 98, 'host_entry', 'antt-elab', 'tests::axioms::host_approval::entry_result_reports_development_authorization_for_plugin_axioms', 'crates/antt-elab/src/tests/axioms/host_approval.rs'),
    unit('98-project-boundary', 98, 'host_entry', 'antt-elab', 'tests::axioms::a_project_cannot_add_an_alternative_to_a_host_pin', 'crates/antt-elab/src/tests/axioms.rs'),
    unit('98-host-mode', 98, 'host_plugin', 'antt-elab', 'tests::axioms::host_approval::a_host_must_opt_into_names_and_a_pin_still_has_to_match', 'crates/antt-elab/src/tests/axioms/host_approval.rs'),
    unit('98-unused-plugin', 98, 'host_plugin', 'antt-elab', 'tests::axioms::pins_include_registered_plugins_even_when_unused', 'crates/antt-elab/src/tests/axioms.rs'),
    integration('98-trusted', 98, 'cli_interfaces_trusted', 'antt', 'cli_interface', 'pinned_axiom_digest_is_enforced_over_trusted_interfaces', 'crates/antt/tests/cli_interface.rs'),
    integration('98-links', 98, 'cli_recheck_links', 'antt', 'cli_interface', 'pinned_axiom_digest_is_enforced_over_rechecked_links', 'crates/antt/tests/cli_interface.rs'),
    unit('98-entry', 98, 'host_entry', 'antt-elab', 'tests::axioms::host_approval::direct_entry_uses_the_same_dependency_sensitive_pin', 'crates/antt-elab/src/tests/axioms/host_approval.rs'),
    unit('98-plugin', 98, 'host_plugin', 'antt-elab', 'tests::axioms::host_approval::a_plugin_filled_axiom_pin_tracks_its_dependency_body', 'crates/antt-elab/src/tests/axioms/host_approval.rs'),
    unit('97-public-child', 97, 'linked_steps', 'antt-elab', 'tests::carried::by_need::a_public_child_loads_its_binary_references_over_parts', 'crates/antt-elab/src/tests/carried/by_need.rs', { role: 'supporting' }),
    { ...integration('97-raw-reads', 97, 'linked_steps', 'antt-elab', 'the_lists_of_raw_looks_are_complete', 'every_reader_is_on_a_list_or_has_its_reason', 'crates/antt-elab/tests/the_lists_of_raw_looks_are_complete.rs'), role: 'supporting' },
    integration('98-structural', 98, 'cli_source_file', 'antt', 'cli_axiom_approval_export', 'the_pin_uses_checked_terms_across_changes_to_binders_and_local_ids', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-file-export', 98, 'cli_source_file', 'antt', 'cli_axiom_approval_export', 'report_exports_a_digest_and_a_stale_pin_fails_after_a_dependency_edit', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    unit('98-warm', 98, 'linked_steps', 'antt-elab', 'tests::axioms::pinned_axiom_loads_opaque_dependencies_on_warm_runs', 'crates/antt-elab/src/tests/axioms.rs'),
    integration('98-transitive-body', 98, 'cli_source_file', 'antt', 'cli_axiom_approval_export', 'a_reviewed_axiom_identity_changes_with_a_transitive_type_dependency_body', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-inferred-instance', 98, 'cli_source_file', 'antt', 'cli_axiom_approval_export', 'a_reviewed_axiom_identity_tracks_inferred_instances_and_nested_type_aliases', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-tactic-output', 98, 'cli_source_file', 'antt', 'cli_axiom_approval_export', 'a_reviewed_axiom_identity_tracks_tactic_output_in_a_statement', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-cli-manifest', 98, 'cli_project_or_folder', 'antt', 'cli_axiom_approval_export', 'a_pin_survives_cache_reuse_and_an_importer_edit_but_not_a_dependency_change', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-import-order', 98, 'linked_steps', 'antt', 'cli_axiom_approval_export', 'a_reviewed_axiom_identity_is_stable_across_import_order', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-import-order-instance', 98, 'linked_steps', 'antt', 'cli_axiom_approval_export', 'a_reviewed_axiom_identity_tracks_the_imported_instance', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('98-core-pin', 98, 'cli_source_file', 'antt', 'cli_axioms', 'a_core_file_requires_a_matching_pin_even_beside_a_bare_name', 'crates/antt/tests/cli_axioms.rs'),
    unit('98-host-stack', 98, 'host_entry', 'antt-elab', 'tests::axioms::host_approval::entry_finish_does_not_authorize_a_pin_when_its_finite_stack_cannot_print_it', 'crates/antt-elab/src/tests/axioms/host_approval.rs'),
    integration('98-native-profile', 98, 'linked_steps', 'antt', 'cli_axiom_approval_export', 'a_native_profile_pin_tracks_the_type_body_across_projects_limits_and_jobs', 'crates/antt/tests/cli_axiom_approval_export.rs'),

    unit('99-host-accept', 99, 'host_entry', 'antt-elab', 'tests::tactics::of_a_plugin::a_host_entry_term_keeps_its_tactics_required_set', 'crates/antt-elab/src/tests/tactics.rs'),
    unit('99-host-refuse', 99, 'host_entry', 'antt-elab', 'tests::entry::a_host_entry_refuses_a_tactic_missing_its_native_required_set', 'crates/antt-elab/src/tests/entry.rs'),
    unit('99-resolver', 99, 'host_plugin', 'antt-elab', 'tests::tactics::of_a_plugin::a_project_resolver_rechecks_a_changed_required_set_route_across_fresh_checks', 'crates/antt-elab/src/tests/tactics.rs'),
    unit('99-required-set', 99, 'host_plugin', 'antt-elab', 'tests::plugin::a_host_term_keeps_its_tactics_required_set', 'crates/antt-elab/src/tests/plugin.rs'),

    unit('100-entry', 100, 'host_entry', 'antt-elab', 'tests::plugin_looks::c117_entry_preserves_fallback_axiom_across_lent_path', 'crates/antt-elab/src/tests/plugin_looks.rs'),
    unit('100-routes', 100, 'host_plugin', 'antt-elab', 'tests::plugin_looks::c117_a_fallback_cycle_keeps_axiom_meaning_across_flat_lent_and_cache_routes', 'crates/antt-elab/src/tests/plugin_looks.rs'),
    unit('100-cycle', 100, 'host_plugin', 'antt-elab', 'tests::plugin_looks::c117_a_cycle_of_two_fall_backs_is_cut_at_one_edge_on_every_road', 'crates/antt-elab/src/tests/plugin_looks.rs'),
    unit('100-required-cycle', 100, 'host_plugin', 'antt-elab', 'tests::plugin_looks::c117_a_required_cycle_is_refused_for_the_same_reason_in_both_root_orders', 'crates/antt-elab/src/tests/plugin_looks.rs'),
    unit('100-missing-fallback', 100, 'host_plugin', 'antt-elab', 'tests::plugin_looks::c117_a_missing_path_cannot_keep_a_stale_fallback_over_the_cache', 'crates/antt-elab/src/tests/plugin_looks.rs'),

    unit('101-host-plugin', 101, 'host_plugin', 'antt-elab', 'tests::plugin::a_plugin_fill_refuses_the_hidden_operator_and_keeps_an_allowed_axiom_control', 'crates/antt-elab/src/tests/plugin.rs'),
    unit('101-host-entry', 101, 'host_entry', 'antt-elab', 'tests::entry::a_host_refusal_of_a_long_operator_preempts_its_shorter_signs', 'crates/antt-elab/src/tests/entry.rs'),
    integration('101-project', 101, 'cli_project_or_folder', 'antt', 'cli_hidden_operator', 'hidden_operator_refusal_is_preserved_at_project_entry', 'crates/antt/tests/cli_hidden_operator.rs'),
    integration('101-interfaces', 101, 'cli_interfaces_trusted', 'antt', 'cli_hidden_operator', 'hidden_long_operator_is_refused_with_short_operators_from_a_trusted_interface', 'crates/antt/tests/cli_hidden_operator.rs'),
    integration('101-header-conflict', 101, 'cli_source_file', 'antt-elab', 'conflicting_import_fixities', 'header_uses_with_conflicting_fixities_are_refused_in_either_order', 'crates/antt-elab/tests/conflicting_import_fixities.rs'),
    integration('101-glob-conflict', 101, 'cli_source_file', 'antt-elab', 'conflicting_import_fixities', 'globs_with_conflicting_fixities_are_refused_in_either_order', 'crates/antt-elab/tests/conflicting_import_fixities.rs'),
    integration('101-late-conflict', 101, 'cli_source_file', 'antt-elab', 'conflicting_import_fixities', 'late_uses_in_named_block_with_conflicting_fixities_are_refused', 'crates/antt-elab/tests/conflicting_import_fixities.rs'),
    integration('101-conflict-control', 101, 'cli_source_file', 'antt-elab', 'conflicting_import_fixities', 'positive_control_one_global_gets_two_fixities', 'crates/antt-elab/tests/conflicting_import_fixities.rs'),
    integration('101-local-control', 101, 'cli_source_file', 'antt-elab', 'conflicting_import_fixities', 'same_fixity_closedfix_and_local_block_fixity_remain_accepted', 'crates/antt-elab/tests/conflicting_import_fixities.rs'),
    integration('101-mutual-conflict', 101, 'cli_source_file', 'antt-elab', 'mutual_block_fixities', 'mutual_fixity_and_late_import_in_reversed_order_are_refused_too', 'crates/antt-elab/tests/mutual_block_fixities.rs'),
    integration('101-mutual-control', 101, 'cli_source_file', 'antt-elab', 'mutual_block_fixities', 'mutual_accepts_own_operator_shared_constructor_and_where_operator', 'crates/antt-elab/tests/mutual_block_fixities.rs'),
    integration('101-package-keyword', 101, 'cli_source_file', 'antt-elab', 'qualified_operators_behind_package', 'package_keyword_and_escaped_package_block_do_not_collide', 'crates/antt-elab/tests/qualified_operators_behind_package.rs'),
    integration('101-package-format', 101, 'cli_source_file', 'antt-elab', 'qualified_operators_behind_package', 'formatter_preserves_escaped_package_mixfix_resolution', 'crates/antt-elab/tests/qualified_operators_behind_package.rs'),
    integration('101-cli-format', 101, 'cli_source_file', 'antt', 'cli_fmt_operators', 'the_editor_formats_a_text_by_its_own_lines_and_not_by_those_on_disk', 'crates/antt/tests/cli_fmt_operators.rs'),
    integration('101-hidden-operator', 101, 'cli_source_file', 'antt', 'cli_hidden_operator', 'hidden_long_operator_preempts_shorter_readings_and_keeps_valid_notation', 'crates/antt/tests/cli_hidden_operator.rs'),
    integration('101-hidden-axiom-identity', 101, 'cli_source_file', 'antt', 'cli_hidden_operator', 'approved_axiom_identity_survives_formatting_and_detects_operator_dependency_changes', 'crates/antt/tests/cli_hidden_operator.rs'),
    integration('101-e269-covered-module', 101, 'cli_source_file', 'antt-elab', 'covered_module_operator', 'record_field_covers_module_operator_in_infix_form', 'crates/antt-elab/tests/covered_module_operator.rs'),
    integration('101-e269-identity', 101, 'cli_source_file', 'antt', 'cli_axiom_approval_export', 'the_approved_member_keeps_its_identity_when_the_formatter_moves_the_imports', 'crates/antt/tests/cli_axiom_approval_export.rs'),
    integration('101-e190-header-order', 101, 'cli_source_file', 'antt-elab', 'record_and_applied_module', 'header_plain_record_and_applied_module_leaf_order_independent', 'crates/antt-elab/tests/record_and_applied_module.rs'),
    integration('101-e190-body-order', 101, 'cli_source_file', 'antt-elab', 'record_and_applied_module', 'body_record_and_applied_module_line_and_leaf_order_independent', 'crates/antt-elab/tests/record_and_applied_module.rs'),

    { ...integration('101-related-glob', 101, 'cli_source_file', 'antt-elab', 'glob_row_named_like_library', 'glob_name_cannot_silently_redirect_a_body_import_from_library', 'crates/antt-elab/tests/glob_row_named_like_library.rs'), role: 'supporting' },
    { ...integration('101-related-rooted', 101, 'cli_source_file', 'antt-elab', 'glob_row_named_like_library', 'rooted_import_and_nearer_explicit_binding_keep_their_meanings', 'crates/antt-elab/tests/glob_row_named_like_library.rs'), role: 'supporting' },
    { ...integration('101-constructor-control', 101, 'cli_source_file', 'antt-elab', 'use_through_type_name', 'original_constructor_name_is_accepted', 'crates/antt-elab/tests/use_through_type_name.rs'), role: 'supporting' },
    { ...integration('101-mount-refusal', 101, 'cli_source_file', 'antt-elab', 'mounted_behind_applied_module', 'mounted_parameterized_library_behind_applied_name_is_refused', 'crates/antt-elab/tests/mounted_behind_applied_module.rs'), role: 'supporting' },
    { ...integration('101-mount-instance', 101, 'cli_source_file', 'antt-elab', 'mounted_behind_applied_module', 'header_imports_behind_applied_name_are_refused_but_explicit_application_works', 'crates/antt-elab/tests/mounted_behind_applied_module.rs'), role: 'supporting' },
    { ...integration('101-mount-control', 101, 'cli_source_file', 'antt-elab', 'mounted_behind_applied_module', 'unparameterized_mounted_library_behind_applied_name_remains_accepted', 'crates/antt-elab/tests/mounted_behind_applied_module.rs'), role: 'supporting' },
    { ...integration('101-related-constructor', 101, 'cli_source_file', 'antt-elab', 'use_through_type_name', 'swapped_constructor_alias_cannot_redirect_imported_binding', 'crates/antt-elab/tests/use_through_type_name.rs'), role: 'supporting' }
]

export const modeIds = [
    'cli_source_file', 'cli_project_or_folder', 'cli_interfaces_trusted', 'cli_recheck_links',
    'host_entry', 'host_plugin', 'linked_steps'
]
