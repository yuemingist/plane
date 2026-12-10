/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { observer } from "mobx-react";
import { FormProvider, useForm } from "react-hook-form";
import useSWR from "swr";
// plane imports
import { useTranslation } from "@plane/i18n";
import { setToast } from "@plane/blocks/toast";
import { EFileAssetType } from "@plane/types";
import { projectIdentifierSanitizer } from "@plane/utils";
// components
import ProjectCommonAttributes from "@/components/project/create/common-attributes";
import ProjectCreateHeader from "@/components/project/create/header";
import ProjectCreateButtons from "@/components/project/create/project-create-buttons";
import {
  extractTemplateErrorMessage,
  getProjectTemplateSummaryCounts,
  resolveSessionIdempotencyKey,
} from "@/components/settings/templates/template-helpers";
import type { TIdempotencySessionCache } from "@/components/settings/templates/template-helpers";
// hooks
import { getCoverImageType, uploadCoverImage } from "@/helpers/cover-image.helper";
import { useProject } from "@/hooks/store/use-project";
import { useAppRouter } from "@/hooks/use-app-router";
import { usePlatformOS } from "@/hooks/use-platform-os";
import { projectTemplateService, projectTemplatesPath } from "@/services/template/project-template.service";
// plane web types
import type { IProjectTemplate, TProject } from "@plane/types";
import { ProjectAttributes } from "./attributes";
import { getProjectFormValues } from "./utils";

export type TCreateProjectFormProps = {
  setToFavorite?: boolean;
  workspaceSlug: string;
  onClose: () => void;
  handleNextStep: (projectId: string) => void;
  data?: Partial<TProject>;
  templateId?: string;
  updateCoverImageStatus: (projectId: string, coverImage: string) => Promise<void>;
};

export const CreateProjectForm = observer(function CreateProjectForm(props: TCreateProjectFormProps) {
  const { setToFavorite, workspaceSlug, data, onClose, handleNextStep, templateId, updateCoverImageStatus } = props;
  // store
  const { t } = useTranslation();
  const router = useAppRouter();
  const { addProjectToFavorites, createProject, createProjectFromTemplate, updateProject } = useProject();
  // states
  const [shouldAutoSyncIdentifier, setShouldAutoSyncIdentifier] = useState(true);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(templateId ?? "");
  const { data: projectTemplates } = useSWR<IProjectTemplate[]>(
    workspaceSlug ? projectTemplatesPath(workspaceSlug) : null,
    () => projectTemplateService.list(workspaceSlug)
  );
  const selectedTemplate = projectTemplates?.find((tpl) => tpl.id === selectedTemplateId) ?? null;
  // form info
  const methods = useForm<TProject>({
    defaultValues: { ...getProjectFormValues(), ...data },
    reValidateMode: "onChange",
  });
  const { handleSubmit, reset, setError, setValue } = methods;
  const { isMobile } = usePlatformOS();
  // ties the pinned action row (outside the form) to the form
  const formId = useId();
  const idempotencyRef = useRef<TIdempotencySessionCache | null>(null);
  const uploadedCoverRef = useRef<{ source: string; url: string } | null>(null);
  const appliedInitialTemplateIdRef = useRef<string | null>(null);

  useEffect(() => {
    idempotencyRef.current = null;
    uploadedCoverRef.current = null;
  }, [selectedTemplateId, workspaceSlug]);

  const applyTemplateDefaults = useCallback(
    (tpl: IProjectTemplate | null) => {
      if (!tpl) return;
      const defaultName = tpl.default_project_name || tpl.name;
      setValue("name", defaultName, { shouldDirty: true });
      if (shouldAutoSyncIdentifier) {
        setValue("identifier", projectIdentifierSanitizer(defaultName).substring(0, 10), { shouldDirty: true });
      }
      setValue("description", tpl.default_project_description ?? "", { shouldDirty: true });
      setValue("network", tpl.network ?? 2, { shouldDirty: true });
      if (tpl.cover_image) {
        setValue("cover_image_url", tpl.cover_image, { shouldDirty: true });
      }
    },
    [setValue, shouldAutoSyncIdentifier]
  );

  useEffect(() => {
    if (!templateId) {
      appliedInitialTemplateIdRef.current = null;
      return;
    }
    if (projectTemplates?.length && appliedInitialTemplateIdRef.current !== templateId) {
      setSelectedTemplateId(templateId);
      const matched = projectTemplates.find((tpl) => tpl.id === templateId) ?? null;
      if (matched) {
        appliedInitialTemplateIdRef.current = templateId;
        applyTemplateDefaults(matched);
      }
    }
  }, [applyTemplateDefaults, templateId, projectTemplates]);
  const handleAddToFavorites = (projectId: string) => {
    if (!workspaceSlug) return;

    addProjectToFavorites(workspaceSlug.toString(), projectId).catch(() => {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("failed_to_remove_project_from_favorites"),
      });
    });
  };

  const onSubmit = async (formData: Partial<TProject>) => {
    // Upper case identifier
    formData.identifier = formData.identifier?.toUpperCase();
    const coverImage = formData.cover_image_url;
    let uploadedAssetUrl: string | null = null;

    if (coverImage) {
      const imageType = getCoverImageType(coverImage);

      if (imageType === "local_static") {
        if (uploadedCoverRef.current && uploadedCoverRef.current.source === coverImage) {
          uploadedAssetUrl = uploadedCoverRef.current.url;
        } else {
          try {
            uploadedAssetUrl = await uploadCoverImage(coverImage, {
              workspaceSlug: workspaceSlug.toString(),
              entityIdentifier: "",
              entityType: EFileAssetType.PROJECT_COVER,
              isUserAsset: false,
            });
            uploadedCoverRef.current = { source: coverImage, url: uploadedAssetUrl };
          } catch (error) {
            console.error("Error uploading cover image:", error);
            setToast({
              type: "error",
              title: t("toast.error"),
              message: error instanceof Error ? error.message : "Failed to upload cover image",
            });
            return Promise.reject(error);
          }
        }
      } else {
        formData.cover_image = coverImage;
        formData.cover_image_asset = null;
      }
    }

    if (selectedTemplateId) {
      const resolvedNetwork = (formData.network === 0 ? 0 : 2) as 0 | 2;
      const resolvedLead =
        typeof formData.project_lead === "string" && formData.project_lead ? formData.project_lead : null;
      const resolvedCover = uploadedAssetUrl ?? formData.cover_image ?? null;
      const resolvedIdentifier = formData.identifier ?? "";
      const resolvedDescription = formData.description ?? "";
      const idempotencyKey = resolveSessionIdempotencyKey(idempotencyRef, {
        workspaceSlug: workspaceSlug.toString(),
        templateId: selectedTemplateId,
        name: formData.name ?? "",
        identifier: resolvedIdentifier,
        description: resolvedDescription,
        coverImage: resolvedCover,
        network: resolvedNetwork,
        projectLead: resolvedLead,
      });

      return createProjectFromTemplate(
        workspaceSlug.toString(),
        selectedTemplateId,
        {
          name: formData.name,
          identifier: resolvedIdentifier,
          description: resolvedDescription,
          cover_image: resolvedCover,
          network: resolvedNetwork,
          project_lead: resolvedLead,
        },
        idempotencyKey
      )
        .then(async (res) => {
          if (uploadedAssetUrl) {
            await updateCoverImageStatus(res.id, uploadedAssetUrl);
            await updateProject(workspaceSlug.toString(), res.id, { cover_image_url: uploadedAssetUrl });
          } else if (coverImage && coverImage.startsWith("http")) {
            await updateCoverImageStatus(res.id, coverImage);
            await updateProject(workspaceSlug.toString(), res.id, { cover_image_url: coverImage });
          }
          idempotencyRef.current = null;
          uploadedCoverRef.current = null;
          setToast({
            type: "success",
            title: t("success"),
            message: t("project_created_successfully"),
          });
          if (setToFavorite) {
            handleAddToFavorites(res.id);
          }
          handleClose();
          router.push(`/${workspaceSlug}/projects/${res.id}/issues`);
          return res;
        })
        .catch((err) => {
          const errorData = (err?.data ?? err ?? {}) as Record<string, unknown>;
          const nameErrors = Array.isArray(errorData.name) ? errorData.name : [];
          const identifierErrors = Array.isArray(errorData.identifier) ? errorData.identifier : [];
          if (nameErrors.includes("PROJECT_NAME_ALREADY_EXIST")) {
            setError("name", { type: "server", message: t("project_name_already_taken") });
            setToast({ type: "error", title: t("toast.error"), message: t("project_name_already_taken") });
          }
          if (identifierErrors.includes("PROJECT_IDENTIFIER_ALREADY_EXIST")) {
            setError("identifier", { type: "server", message: t("project_identifier_already_taken") });
            setToast({ type: "error", title: t("toast.error"), message: t("project_identifier_already_taken") });
          }
          if (!nameErrors.length && !identifierErrors.length) {
            setToast({
              type: "error",
              title: t("toast.error"),
              message: extractTemplateErrorMessage(errorData, t("something_went_wrong")),
            });
          }
        });
    }

    return createProject(workspaceSlug.toString(), formData)
      .then(async (res) => {
        if (uploadedAssetUrl) {
          await updateCoverImageStatus(res.id, uploadedAssetUrl);
          await updateProject(workspaceSlug.toString(), res.id, { cover_image_url: uploadedAssetUrl });
        } else if (coverImage && coverImage.startsWith("http")) {
          await updateCoverImageStatus(res.id, coverImage);
          await updateProject(workspaceSlug.toString(), res.id, { cover_image_url: coverImage });
        }
        uploadedCoverRef.current = null;
        setToast({
          type: "success",
          title: t("success"),
          message: t("project_created_successfully"),
        });

        if (setToFavorite) {
          handleAddToFavorites(res.id);
        }
        return handleNextStep(res.id);
      })
      .catch((err) => {
        try {
          // Handle the new error format where codes are nested in arrays under field names
          const errorData = err?.data ?? {};

          const nameError = errorData.name?.includes("PROJECT_NAME_ALREADY_EXIST");
          const identifierError = errorData?.identifier?.includes("PROJECT_IDENTIFIER_ALREADY_EXIST");
          const nameSpecialCharError = errorData?.name?.includes("PROJECT_NAME_CANNOT_CONTAIN_SPECIAL_CHARACTERS");

          if (nameError || identifierError || nameSpecialCharError) {
            if (nameError) {
              setToast({
                type: "error",
                title: t("toast.error"),
                message: t("project_name_already_taken"),
              });
            }

            if (identifierError) {
              setToast({
                type: "error",
                title: t("toast.error"),
                message: t("project_identifier_already_taken"),
              });
            }

            if (nameSpecialCharError) {
              setToast({
                type: "error",
                title: t("toast.error"),
                message: t("project_name_cannot_contain_special_characters"),
              });
            }
          } else {
            setToast({
              type: "error",
              title: t("toast.error"),
              message: t("something_went_wrong"),
            });
          }
        } catch (error) {
          // Fallback error handling if the error processing fails
          console.error("Error processing API error:", error);
          setToast({
            type: "error",
            title: t("toast.error"),
            message: t("something_went_wrong"),
          });
        }
      });
  };

  const handleClose = () => {
    idempotencyRef.current = null;
    uploadedCoverRef.current = null;
    appliedInitialTemplateIdRef.current = null;
    onClose();
    setShouldAutoSyncIdentifier(true);
    setSelectedTemplateId(templateId ?? "");
    setTimeout(() => {
      reset();
    }, 300);
  };

  const templateSummaryCounts = selectedTemplate ? getProjectTemplateSummaryCounts(selectedTemplate) : null;

  return (
    <FormProvider {...methods}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col p-3">
          <ProjectCreateHeader handleClose={handleClose} isMobile={isMobile} />
          <form id={formId} onSubmit={handleSubmit(onSubmit)} className="flex min-h-0 flex-1 flex-col px-3">
            {/* the fields scroll under the cover so the action row stays pinned */}
            <div className="-mx-0.5 mt-8.5 min-h-0 flex-1 space-y-6 overflow-y-auto px-0.5 pt-0.5 pb-5">
              {(projectTemplates?.length ?? 0) > 0 && (
                <div className="flex flex-col gap-2 rounded-md border border-subtle bg-layer-1 p-3">
                  <label htmlFor="create-project-template-select" className="text-body-xs-medium text-primary">
                    {t("templates.settings.use_project_template.select_template")}
                  </label>
                  <select
                    id="create-project-template-select"
                    className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                    value={selectedTemplateId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedTemplateId(nextId);
                      const matched = projectTemplates?.find((tpl) => tpl.id === nextId) ?? null;
                      applyTemplateDefaults(matched);
                    }}
                  >
                    <option value="">{t("templates.settings.use_project_template.no_template")}</option>
                    {projectTemplates?.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                  {selectedTemplate && templateSummaryCounts && (
                    <p className="text-body-xs-regular text-tertiary">
                      {t("templates.settings.use_project_template.summary", templateSummaryCounts)}
                    </p>
                  )}
                </div>
              )}
              <ProjectCommonAttributes
                setValue={setValue}
                isMobile={isMobile}
                shouldAutoSyncIdentifier={shouldAutoSyncIdentifier}
                setShouldAutoSyncIdentifier={setShouldAutoSyncIdentifier}
              />
              <ProjectAttributes isMobile={isMobile} />
            </div>
          </form>
        </div>
        <ProjectCreateButtons handleClose={handleClose} formId={formId} />
      </div>
    </FormProvider>
  );
});
