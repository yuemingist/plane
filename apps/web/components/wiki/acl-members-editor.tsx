/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { DeleteOutline } from "@makeplane/propel/icons";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { EUserPermissions } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TProjectMembership, TWikiShareMember, TWikiShareRole } from "@plane/types";
import { getFileURL } from "@plane/utils";
import { useMember } from "@/hooks/store/use-member";
import projectMemberService from "@/services/project/project-member.service";

type Props = {
  workspaceSlug: string;
  projectId: string;
  members: TWikiShareMember[];
  canManage: boolean;
  isBusy?: boolean;
  isPendingAcl?: boolean;
  errorMessage?: string | null;
  maxMembers?: number;
  onUpsertMember: (projectMemberId: string, role: TWikiShareRole) => Promise<void>;
  onRemoveMember: (projectMemberId: string) => Promise<void>;
};

export const AclMembersEditor = observer(function AclMembersEditor(props: Props) {
  const {
    workspaceSlug,
    projectId,
    members,
    canManage,
    isBusy = false,
    isPendingAcl = false,
    errorMessage,
    maxMembers = 200,
    onUpsertMember,
    onRemoveMember,
  } = props;

  const { t } = useTranslation();
  const { getUserDetails } = useMember();

  const [selectedProjectMemberId, setSelectedProjectMemberId] = useState("");
  const [selectedRole, setSelectedRole] = useState<TWikiShareRole>("viewer");

  const { data: projectMembers } = useSWR<TProjectMembership[]>(
    canManage && workspaceSlug && projectId ? ["PROJECT_ACL_CANDIDATES", workspaceSlug, projectId] : null,
    () => projectMemberService.fetchProjectMembers(workspaceSlug, projectId)
  );

  const existingIds = useMemo(() => new Set(members.map((m) => m.project_member_id)), [members]);

  const candidates = useMemo(() => {
    if (!projectMembers) return [];
    const list: Array<{
      projectMemberId: string;
      userId: string;
      displayName: string;
      isGuest: boolean;
    }> = [];
    for (const pm of projectMembers) {
      const pmId = pm.id ? String(pm.id) : "";
      if (!pmId || existingIds.has(pmId)) continue;
      const userDetails = getUserDetails(pm.member);
      const isGuest =
        Number(pm.role) === Number(EUserPermissions.GUEST) ||
        Number(pm.original_role ?? pm.role) === Number(EUserPermissions.GUEST);
      list.push({
        projectMemberId: pmId,
        userId: pm.member,
        displayName: userDetails?.display_name ?? pm.member,
        isGuest,
      });
    }
    return list;
  }, [projectMembers, existingIds, getUserDetails]);

  const selectedCandidate = candidates.find((c) => c.projectMemberId === selectedProjectMemberId);
  const canGrantEditorToSelected = !selectedCandidate?.isGuest;
  const effectiveSelectedRole: TWikiShareRole = canGrantEditorToSelected ? selectedRole : "viewer";

  const projectMemberRoleById = useMemo(() => {
    const map = new Map<string, number>();
    for (const pm of projectMembers ?? []) {
      const pmId = pm.id ? String(pm.id) : "";
      if (pmId) {
        map.set(pmId, Number(pm.original_role ?? pm.role));
      }
    }
    return map;
  }, [projectMembers]);

  const handleAdd = async () => {
    if (!selectedProjectMemberId || isBusy || members.length >= maxMembers) return;
    await onUpsertMember(selectedProjectMemberId, effectiveSelectedRole);
    setSelectedProjectMemberId("");
    setSelectedRole("viewer");
  };

  return (
    <div className="space-y-4">
      {isPendingAcl && (
        <p
          role="status"
          className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-body-xs-regular text-secondary"
        >
          {t("wiki_acl.pending_apply")}
        </p>
      )}
      {errorMessage && (
        <p
          role="alert"
          className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
        >
          {errorMessage}
        </p>
      )}

      {canManage && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t("wiki_acl.select_member")}
              value={selectedProjectMemberId}
              disabled={isBusy || members.length >= maxMembers}
              onChange={(event) => {
                const nextId = event.target.value;
                setSelectedProjectMemberId(nextId);
                const candidate = candidates.find((c) => c.projectMemberId === nextId);
                if (candidate?.isGuest) {
                  setSelectedRole("viewer");
                }
              }}
              className="min-w-44 flex-1 rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
            >
              <option value="">{t("wiki_acl.select_member")}</option>
              {candidates.map((candidate) => (
                <option key={candidate.projectMemberId} value={candidate.projectMemberId}>
                  {candidate.displayName}
                  {candidate.isGuest ? ` (${t("wiki_acl.guest_readonly")})` : ""}
                </option>
              ))}
            </select>
            <select
              aria-label={t("wiki_acl.role_label")}
              value={effectiveSelectedRole}
              disabled={isBusy || !selectedProjectMemberId}
              onChange={(event) => setSelectedRole(event.target.value as TWikiShareRole)}
              className="rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
            >
              <option value="viewer">{t("wiki_acl.roles.viewer")}</option>
              {canGrantEditorToSelected && <option value="editor">{t("wiki_acl.roles.editor")}</option>}
            </select>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.add")}
              disabled={!selectedProjectMemberId || isBusy || members.length >= maxMembers}
              loading={isBusy}
              onClick={() => void handleAdd()}
            />
          </div>
          <p className="text-caption-sm-regular text-tertiary">
            {members.length}/{maxMembers}
          </p>
        </div>
      )}

      {members.length === 0 ? (
        <p className="py-3 text-body-xs-regular text-tertiary">{t("wiki_acl.empty_members")}</p>
      ) : (
        <ul className="divide-y divide-subtle">
          {members.map((member) => {
            const memberRoleValue = projectMemberRoleById.get(member.project_member_id);
            const isProjectGuest = memberRoleValue === EUserPermissions.GUEST;
            return (
              <li key={member.project_member_id} className="flex items-center justify-between gap-2 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Avatar
                    alt={member.user.name}
                    fallback={member.user.name?.[0]?.toUpperCase()}
                    src={getFileURL(member.user.avatar_url ?? "")}
                    size="sm"
                  />
                  <span className="truncate text-body-xs-medium text-primary">{member.user.name}</span>
                  {isProjectGuest && <Badge size="sm" variant="neutral" label={t("wiki_acl.guest_readonly")} />}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {canManage ? (
                    <>
                      <select
                        aria-label={`${t("wiki_acl.role_label")}: ${member.user.name}`}
                        value={member.role}
                        disabled={isBusy}
                        onChange={(event) =>
                          void onUpsertMember(member.project_member_id, event.target.value as TWikiShareRole)
                        }
                        className="rounded-md border border-subtle bg-surface-1 px-2 py-1 text-caption-md-regular text-primary"
                      >
                        <option value="viewer">{t("wiki_acl.roles.viewer")}</option>
                        {!isProjectGuest && <option value="editor">{t("wiki_acl.roles.editor")}</option>}
                      </select>
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={isBusy}
                        aria-label={`${t("common.remove")}: ${member.user.name}`}
                        icon={<Icon icon={DeleteOutline} />}
                        onClick={() => void onRemoveMember(member.project_member_id)}
                      />
                    </>
                  ) : (
                    <Badge size="sm" variant="neutral" label={t(`wiki_acl.roles.${member.role}`)} />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
