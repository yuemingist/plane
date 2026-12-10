/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState, useRef, useEffect } from "react";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { autoScrollForElements } from "@atlaskit/pragmatic-drag-and-drop-auto-scroll/element";
import { observer } from "mobx-react";
import { useParams, usePathname } from "next/navigation";
import { Collapsible } from "@makeplane/propel/components/collapsible";
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { AddOutline, CloseOutline, MoreHorizontalOutline, SearchOutline } from "@makeplane/propel/icons";
// plane imports
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Icon } from "@makeplane/propel/components/icon";
import { ListItem, ListItemLabel } from "@makeplane/propel/components/list";
import { ListItemButton } from "@makeplane/propel/elements/list";
import { setToast } from "@plane/blocks/toast";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { Loader } from "@plane/blocks/skeleton";
import { copyUrlToClipboard, cn, orderJoinedProjects } from "@plane/utils";
// components
import { CreateProjectModal } from "@/components/project/create-project-modal";
// hooks
import { useAppTheme } from "@/hooks/store/use-app-theme";
import { useCommandPalette } from "@/hooks/store/use-command-palette";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { useProjectNavigationPreferences } from "@/hooks/use-navigation-preferences";
// plane web imports
import type { TProject } from "@plane/types";
// local imports
import { SidebarProjectsListItem } from "./projects-list-item";

export const SidebarProjectsList = observer(function SidebarProjectsList() {
  // states
  const [isAllProjectsListOpen, setIsAllProjectsListOpen] = useState(true);
  const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false); // scroll animation state
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // refs
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  // store hooks
  const { t } = useTranslation();
  const { toggleCreateProjectModal } = useCommandPalette();
  const { allowPermissions } = useUserPermissions();
  const { preferences: projectPreferences } = useProjectNavigationPreferences();
  const { isExtendedProjectSidebarOpened, toggleExtendedProjectSidebar } = useAppTheme();

  const { loader, getPartialProjectById, joinedProjectIds: joinedProjects, updateProjectView } = useProject();
  // router params
  const { workspaceSlug } = useParams();
  const pathname = usePathname();

  // auth
  const isAuthorizedUser = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.WORKSPACE
  );

  const hasJoinedProjects = joinedProjects.length > 0;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isFiltering = hasJoinedProjects && isSearchOpen && normalizedQuery.length > 0;

  // When filtering, search across ALL joined projects (ignoring showLimitedProjects folding)
  const displayedProjects = isFiltering
    ? joinedProjects.filter((projectId) => {
        const project = getPartialProjectById(projectId);
        if (!project) return false;
        const name = (project.name ?? "").toLowerCase();
        const identifier = (project.identifier ?? "").toLowerCase();
        return name.includes(normalizedQuery) || identifier.includes(normalizedQuery);
      })
    : projectPreferences.showLimitedProjects
      ? joinedProjects.slice(0, projectPreferences.limitedProjectsCount)
      : joinedProjects;

  // Check if there are more projects to show
  const hasMoreProjects =
    !isFiltering &&
    projectPreferences.showLimitedProjects &&
    joinedProjects.length > projectPreferences.limitedProjectsCount;

  const handleCopyText = (projectId: string) => {
    void copyUrlToClipboard(`${workspaceSlug}/projects/${projectId}/issues`).then((copied) => {
      if (copied) {
        setToast({
          type: "success",
          title: t("link_copied"),
          message: t("project_link_copied_to_clipboard"),
        });
      }
      return undefined;
    });
  };

  const handleOnProjectDrop = (
    sourceId: string | undefined,
    destinationId: string | undefined,
    shouldDropAtEnd: boolean
  ) => {
    if (!sourceId || !destinationId || !workspaceSlug) return;
    if (sourceId === destinationId) return;

    const joinedProjectsList: TProject[] = [];
    joinedProjects.map((projectId) => {
      const projectDetails = getPartialProjectById(projectId);
      if (projectDetails) joinedProjectsList.push(projectDetails);
    });

    const sourceIndex = joinedProjects.indexOf(sourceId);
    const destinationIndex = shouldDropAtEnd ? joinedProjects.length : joinedProjects.indexOf(destinationId);

    if (joinedProjectsList.length <= 0) return;

    const updatedSortOrder = orderJoinedProjects(sourceIndex, destinationIndex, sourceId, joinedProjectsList);
    if (updatedSortOrder != undefined)
      updateProjectView(workspaceSlug.toString(), sourceId, { sort_order: updatedSortOrder }).catch(() => {
        setToast({
          type: "error",
          title: t("error"),
          message: t("something_went_wrong"),
        });
      });
  };

  /**
   * Implementing scroll animation styles based on the scroll length of the container
   */
  useEffect(() => {
    const handleScroll = () => {
      if (containerRef.current) {
        const scrollTop = containerRef.current.scrollTop;
        setIsScrolled(scrollTop > 0);
      }
    };
    const currentContainerRef = containerRef.current;
    if (currentContainerRef) {
      currentContainerRef.addEventListener("scroll", handleScroll);
    }
    return () => {
      if (currentContainerRef) {
        currentContainerRef.removeEventListener("scroll", handleScroll);
      }
    };
  }, [containerRef]);

  useEffect(() => {
    const element = containerRef.current;

    if (!element) return;

    return combine(
      autoScrollForElements({
        element,
        canScroll: ({ source }) => source?.data?.dragInstanceId === "PROJECTS",
        getAllowedAxis: () => "vertical",
      })
    );
  }, [containerRef]);

  const toggleListDisclosure = (isOpen: boolean) => {
    setIsAllProjectsListOpen(isOpen);
    localStorage.setItem("isAllProjectsListOpen", isOpen.toString());
  };
  useEffect(() => {
    if (pathname.includes("projects")) {
      setIsAllProjectsListOpen(true);
      localStorage.setItem("isAllProjectsListOpen", "true");
    }
  }, [pathname]);

  useEffect(() => {
    if (isSearchOpen) {
      searchInputRef.current?.focus();
    }
  }, [isSearchOpen]);

  useEffect(() => {
    if (!hasJoinedProjects && (isSearchOpen || searchQuery !== "")) {
      setIsSearchOpen(false);
      setSearchQuery("");
    }
  }, [hasJoinedProjects, isSearchOpen, searchQuery]);

  const handleOpenSearch = () => {
    setIsSearchOpen(true);
    if (!isAllProjectsListOpen) {
      toggleListDisclosure(true);
    }
  };

  const handleCloseAndClearSearch = () => {
    setSearchQuery("");
    setIsSearchOpen(false);
  };

  return (
    <>
      {workspaceSlug && (
        <CreateProjectModal
          isOpen={isProjectModalOpen}
          onClose={() => setIsProjectModalOpen(false)}
          setToFavorite={false}
          workspaceSlug={workspaceSlug.toString()}
        />
      )}
      <div
        ref={containerRef}
        className={cn({
          "border-t border-strong": isScrolled,
        })}
      >
        <>
          <Collapsible
            placement="sidebar"
            // the group marker lives on the root: CollapsibleHeader takes no className. The root extends into
            // the left gutter so absolutely positioned drag handles stay visible while the header and rows
            // keep the same start as other sidebar sections.
            render={
              <div className="group/projects-section -ml-3 w-[calc(100%+0.75rem)]! [&>div:first-child]:ml-3 [&>div:first-child]:w-[calc(100%-0.75rem)]!" />
            }
            open={isAllProjectsListOpen}
            onOpenChange={toggleListDisclosure}
            trigger={<span className="text-body-xs-semibold whitespace-nowrap text-tertiary">{t("projects")}</span>}
            trailing={
              hasJoinedProjects || isAuthorizedUser ? (
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 text-placeholder transition-opacity",
                    isSearchOpen
                      ? "pointer-events-auto opacity-100"
                      : "pointer-events-none opacity-0 group-focus-within/projects-section:pointer-events-auto group-focus-within/projects-section:opacity-100 group-hover/projects-section:pointer-events-auto group-hover/projects-section:opacity-100"
                  )}
                >
                  {hasJoinedProjects && (
                    <Tooltip label={t("projects_sidebar.filter_aria_label")}>
                      <IconButton
                        variant="ghost"
                        size="xs"
                        showTooltip={false}
                        icon={<Icon icon={SearchOutline} />}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isSearchOpen) {
                            handleCloseAndClearSearch();
                          } else {
                            handleOpenSearch();
                          }
                        }}
                        aria-label={t("projects_sidebar.filter_aria_label")}
                        aria-expanded={isSearchOpen}
                      />
                    </Tooltip>
                  )}
                  {isAuthorizedUser && (
                    <Tooltip label={t("create_project")}>
                      <IconButton
                        variant="ghost"
                        size="xs"
                        showTooltip={false}
                        icon={<Icon icon={AddOutline} />}
                        onClick={() => {
                          setIsProjectModalOpen(true);
                        }}
                        aria-label={t("aria_labels.projects_sidebar.create_new_project")}
                      />
                    </Tooltip>
                  )}
                </span>
              ) : null
            }
          >
            <div className="pl-3">
              {hasJoinedProjects && isSearchOpen && (
                <div className="mb-1.5 pr-1">
                  <InputField
                    ref={searchInputRef}
                    type="text"
                    size="md"
                    orientation="vertical"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        handleCloseAndClearSearch();
                      }
                    }}
                    placeholder={t("projects_sidebar.filter_placeholder")}
                    aria-label={t("projects_sidebar.filter_aria_label")}
                    autoComplete="off"
                    spellCheck={false}
                    startIcon={<Icon icon={SearchOutline} tint="tertiary" />}
                    endIcon={
                      <IconButton
                        variant="ghost"
                        size="xs"
                        showTooltip={false}
                        icon={<Icon icon={CloseOutline} size="xs" />}
                        aria-label={t("projects_sidebar.clear_filter_aria_label")}
                        onClick={handleCloseAndClearSearch}
                      />
                    }
                  />
                </div>
              )}
              <div className="flex w-full flex-col gap-px">
                {loader === "init-loader" && (
                  <Loader className="w-full space-y-1.5">
                    {Array.from({ length: 4 }).map((_, index) => (
                      // oxlint-disable-next-line react/no-array-index-key
                      <Loader.Item key={index} height="28px" />
                    ))}
                  </Loader>
                )}
                {isFiltering && displayedProjects.length === 0 ? (
                  <div
                    role="status"
                    aria-live="polite"
                    className="my-1 flex flex-col items-center gap-1.5 rounded-md border border-dashed border-subtle bg-layer-1/50 px-2.5 py-3 text-center"
                  >
                    <p className="text-caption-sm-regular text-tertiary">{t("projects_sidebar.filter_empty")}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      stretch="auto"
                      label={t("projects_sidebar.clear_filter_button")}
                      onClick={handleCloseAndClearSearch}
                    />
                  </div>
                ) : (
                  displayedProjects.map((projectId, index) => (
                    <SidebarProjectsListItem
                      key={projectId}
                      projectId={projectId}
                      handleCopyText={() => handleCopyText(projectId)}
                      projectListType={"JOINED"}
                      disableDrag={isFiltering}
                      disableDrop={isFiltering}
                      isLastChild={index === displayedProjects.length - 1}
                      handleOnProjectDrop={handleOnProjectDrop}
                    />
                  ))
                )}
                {hasMoreProjects && (
                  <ListItem density="comfortable">
                    <ListItemButton
                      type="button"
                      onClick={() => toggleExtendedProjectSidebar()}
                      id="extended-project-sidebar-toggle"
                      aria-label={t(
                        isExtendedProjectSidebarOpened
                          ? "aria_labels.projects_sidebar.close_extended_sidebar"
                          : "aria_labels.projects_sidebar.open_extended_sidebar"
                      )}
                    >
                      <Icon icon={MoreHorizontalOutline} />
                      <ListItemLabel>
                        {isExtendedProjectSidebarOpened ? t("sidebar.hide") : t("sidebar.more")}
                      </ListItemLabel>
                    </ListItemButton>
                  </ListItem>
                )}
              </div>
            </div>
          </Collapsible>
        </>

        {isAuthorizedUser && joinedProjects?.length === 0 && (
          <ListItem density="comfortable">
            <ListItemButton
              type="button"
              onClick={() => {
                toggleCreateProjectModal(true);
              }}
            >
              <ListItemLabel>{t("add_project")}</ListItemLabel>
            </ListItemButton>
          </ListItem>
        )}
      </div>
    </>
  );
});
