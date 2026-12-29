'use client'

import React, { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { isCancelledError, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { InferRouterInputs } from '@orpc/server'
import { isStaffUser, useRequireAuth } from '@/lib/hooks/auth'
import Button from '@/components/Button'
import Checkbox from '@/components/Checkbox'
import Radio from '@/components/Radio'
import FilterDropdown from '@/components/FilterDropdown'
import DescriptionTips from '@/components/DescriptionTips'
import SkillPicker from '@/components/SkillPicker'
import Modal from '@/components/ui/Modal'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import ChangesRequestedBanner from '@/components/ChangesRequestedBanner'
import FormLabel from '@/components/FormLabel'
import Input from '@/components/ui/Input'
import { P } from '@/components/Text'
import Textarea from '@/components/ui/Textarea'
import NewTaskForm, { type NewTask } from '@/components/NewTaskForm'
import DraftTaskRow, { type TaskDraft } from '@/components/DraftTaskRow'
import { useToast } from '@/lib/toast'
import { toDateInputValue, fromDateInputValue } from '@/lib/format-date'
import { orpc } from '@/lib/orpc'
import { PRIORITY_OPTIONS } from '@/lib/project-priority'
import { UNAPPROVED_STATUSES } from '@/lib/project-status'
import { runsTeam } from '@/lib/team-access'
import { SECTION_CARD } from '@/lib/ui-classes'
import type { AppRouter } from '@/server/router'

// A new proposal starts saving itself once the title or the description has this much in it.
const AUTOSAVE_MIN_TITLE = 3
const AUTOSAVE_MIN_DESCRIPTION = 20
const AUTOSAVE_DELAY_MS = 1500
const READ_ATTEMPTS = 3

interface SelectedSkill {
  skillId: number
  proficiencyLevel: string
}

const PROJECT_TYPES = [
  { value: '', label: 'Select a project type…' },
  { value: 'sprint', label: 'Sprint (1-2 weeks) - Focused burst of work with clear deliverable' },
  { value: 'container', label: 'Time-boxed (1-3 months) - Defined scope with end date' },
  { value: 'ongoing', label: 'Ongoing - Continuous work without fixed end date' },
  { value: 'one_off', label: 'One-off task - Single deliverable, minimal coordination' },
]

// COUNTRY_WIDE is an older project's "Across the country", which says neither; never chosen.
type Reach = 'COUNTRY_WIDE' | 'NATIONWIDE' | 'LOCAL' | 'CITY' | 'REMOTE'
type InPerson = Exclude<Reach, 'REMOTE' | 'COUNTRY_WIDE'>
const mode = (reach: Reach) =>
  reach === 'REMOTE' ? 'online' : reach === 'COUNTRY_WIDE' ? '' : 'in_person'
const MODE_OPTIONS = [
  { value: 'online', label: 'Online' },
  { value: 'in_person', label: 'In person' },
]
const IN_PERSON_OPTIONS: { value: InPerson; label: string }[] = [
  { value: 'NATIONWIDE', label: 'Anywhere in the country' },
  { value: 'LOCAL', label: 'In a local group' },
  { value: 'CITY', label: 'In a town or city' },
]
const POOL = 'pool'

type CreateProjectInput = InferRouterInputs<AppRouter>['projects']['create']
type UpdateProjectInput = InferRouterInputs<AppRouter>['projects']['update']
type FieldPatch = Partial<Omit<UpdateProjectInput, 'id'>>

/** The fields that differ between two create payloads, as an update; null when none do. */
function changedSince(
  sent: CreateProjectInput,
  now: CreateProjectInput,
  userId: number,
): FieldPatch | null {
  const { tasks: _tasks, saveAsDraft: _saveAsDraft, wantToOwn, ...fields } = now
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    const before = sent[key as keyof CreateProjectInput]
    if (JSON.stringify(value) !== JSON.stringify(before)) patch[key] = value
  }
  if (wantToOwn !== sent.wantToOwn) patch.assigneeId = wantToOwn ? userId : null
  return Object.keys(patch).length > 0 ? (patch as FieldPatch) : null
}

type ProjectEditorProps =
  | { projectId: number; variant?: undefined; onCancel?: never }
  | {
      projectId?: undefined
      variant: 'volunteer' | 'admin'
      onCancel?: () => void
      /** The team a new project starts in, from its team's page. */
      teamId?: number
    }

export default function ProjectEditor(props: ProjectEditorProps) {
  const router = useRouter()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { user } = useRequireAuth()

  // Which variant created this screen — only meaningful before a project id exists, to
  // pick the create endpoint and review-notice wording. Once an id exists (from the
  // start, or from a lazy create below), org-ness comes from the loaded project instead.
  const initialVariant = props.projectId === undefined ? props.variant : undefined

  const [projectId, setProjectId] = useState<number | undefined>(props.projectId)
  const [creatingDraft, setCreatingDraft] = useState(false)
  const [autosaveError, setAutosaveError] = useState<string | null>(null)
  const creation = useRef<Promise<number | null> | null>(null)
  const [permissionChecked, setPermissionChecked] = useState(false)
  const [canEdit, setCanEdit] = useState(true)
  const [initialized, setInitialized] = useState(false)
  const [showPublishModal, setShowPublishModal] = useState(false)
  const [showDeleteDraftModal, setShowDeleteDraftModal] = useState(false)
  const [showDeleteProjectModal, setShowDeleteProjectModal] = useState(false)
  const [deleteTaskTarget, setDeleteTaskTarget] = useState<{
    projectId: number
    taskId: number
  } | null>(null)
  const [taskDrafts, setTaskDrafts] = useState<Record<number, TaskDraft>>({})

  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [projectType, setProjectType] = useState('')
  const [hoursPerWeek, setHoursPerWeek] = useState('')
  const [totalHours, setTotalHours] = useState('')
  const [urgency, setUrgency] = useState('medium')
  const [reach, setReach] = useState<Reach>('REMOTE')
  const [localGroupId, setLocalGroupId] = useState('')
  const [city, setCity] = useState('')
  // The town last saved, to put back when the field is emptied: a town is required.
  const savedCity = useRef('')
  // A global admin's choice of chapter; everyone else's projects are in their own.
  const [chapterValue, setChapterValue] = useState('')
  const [teamId, setTeamId] = useState('')
  const [duration, setDuration] = useState('')
  const [startDate, setStartDate] = useState('')
  // Set by a Submit with no tasks; the error under Tasks shows until one is added.
  const [submitWithoutTasks, setSubmitWithoutTasks] = useState(false)
  const [durationDays, setDurationDays] = useState('')
  const [projectDeadline, setProjectDeadline] = useState('')
  const [collaborationLink, setCollaborationLink] = useState('')
  const [skills, setSkills] = useState<SelectedSkill[]>([])
  const [seekingHelp, setSeekingHelp] = useState(true)
  const [autoAccept, setAutoAccept] = useState(true)
  const [alwaysAsk, setAlwaysAsk] = useState(false)
  const [showTimeline, setShowTimeline] = useState(false)
  const [wantToOwn, setWantToOwn] = useState(false)

  const isGlobal = Boolean(user?.access.globalAdmin)
  const { data: chapters = [] } = useQuery({
    ...orpc.chapters.list.queryOptions(),
    enabled: isGlobal,
  })

  const { data: teamsData } = useQuery(orpc.teams.list.queryOptions())
  const teams = teamsData?.teams ?? []

  const { data: projectData, isPending: loadingProject } = useQuery({
    ...orpc.projects.getById.queryOptions({ input: { id: projectId ?? 0 } }),
    enabled: !!user && projectId !== undefined,
  })

  // Its local groups are those of the chapter it is in, or that a global admin is moving it to.
  const chapterInView =
    isGlobal && chapterValue !== ''
      ? chapterValue === POOL
        ? null
        : Number(chapterValue)
      : (projectData?.nationalChapterId ?? user?.access.chapterId ?? null)
  const { data: localGroupsData } = useQuery({
    ...orpc.localGroups.list.queryOptions({ input: { chapterId: chapterInView ?? undefined } }),
    enabled: chapterInView !== null,
  })
  const chapterGroups = chapterInView === null ? [] : (localGroupsData?.groups ?? [])

  // Until a draft this screen created has loaded, it is still the draft being written: its task
  // form must stay mounted, or what is typed into it is lost when the autosave lands.
  const isDraft = projectData ? projectData.status === 'draft' : initialVariant !== undefined
  // Owner-only fields (deadline, show timeline): the server holds the same line.
  const canEditOwnerFields =
    canEdit && (projectId === undefined || projectData?.permissions.includes('project.manage'))
  // A draft's proposer submits or deletes it, and so may its admins when the proposer is gone.
  const canPublishDraft = projectData?.permissions.includes('project.publishDraft') ?? false
  const taskCount = projectData?.tasks.length ?? 0
  // Org-proposed AND template-originated drafts both skip review and publish straight live —
  // see the self-publish gate in server/routers/projects.ts:publishDraft. A template-originated
  // draft can't exist before a project id does, so `initialVariant` never needs to cover it.
  const isOrgDraft = projectData
    ? projectData.isOrgProposed || projectData.templateOriginId !== null
    : initialVariant === 'admin'
  // A volunteer's proposal is a skeleton: the idea, why, and a rough outline. Effort, dates and
  // skills wait for Planning, once it is approved. Org and template drafts skip Planning.
  // Until a lazily created draft has loaded, the variant that opened the screen decides. A
  // planned project sent back for changes keeps its plan, as the server does (addsOutlineTasks).
  const isSkeleton =
    !isOrgDraft &&
    (projectData
      ? projectData.stage === 'proposal' && projectData.plannedAt === null
      : initialVariant !== 'admin')
  // Its reviewers set a project's priority, and choose a team for a proposal; its proposer may
  // put it in a team they run. A new project goes in the creator's chapter, where staff triage.
  const canTriage = projectData
    ? projectData.permissions.includes('project.triage')
    : isStaffUser(user)
  // The server's line: until approved, anyone else moves a proposal only among the teams they
  // run (lead or deputise) in its chapter, and leaves alone a team its reviewers chose.
  const isProposal = projectData ? UNAPPROVED_STATUSES.includes(projectData.status) : true
  const runTeams = teams.filter(
    (t) => runsTeam(t.viewerRole) && t.nationalChapterId === chapterInView,
  )
  const teamOptions =
    canTriage || !isProposal
      ? teams
      : teamId === '' || runTeams.some((t) => String(t.id) === teamId)
        ? runTeams
        : []

  // A new project starts in the team it was opened from, or a proposal in the one team its
  // proposer runs. A global admin's goes in that team's chapter.
  const teamDefaulted = useRef(false)
  const startingTeamId = props.projectId === undefined ? props.teamId : undefined
  useEffect(() => {
    if (teamDefaulted.current || projectId !== undefined || !teamsData || !user) return
    teamDefaulted.current = true
    const startable = isGlobal
      ? teams
      : canTriage
        ? teams.filter((t) => t.nationalChapterId === chapterInView)
        : runTeams
    const start =
      startable.find((t) => t.id === startingTeamId) ??
      (!canTriage && runTeams.length === 1 ? runTeams[0] : null)
    if (!start) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTeamId(String(start.id))
    if (isGlobal)
      setChapterValue(start.nationalChapterId === null ? POOL : String(start.nationalChapterId))
  }, [
    teamsData,
    user,
    teams,
    runTeams,
    canTriage,
    isGlobal,
    chapterInView,
    startingTeamId,
    projectId,
  ])

  useEffect(() => {
    if (!projectData || initialized) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInitialized(true)
    const data = projectData
    setTitle(data.title)
    setDescription(data.description ?? '')
    setCollaborationLink(data.collaborationLink ?? '')
    setSkills((data.skills ?? []).map((s) => ({ skillId: s.id, proficiencyLevel: 'intermediate' })))
    setProjectType(data.projectType ?? '')
    setHoursPerWeek(data.timeCommitmentHoursPerWeek?.toString() ?? '')
    setTotalHours(data.estimatedTotalHours?.toString() ?? '')
    setUrgency(data.urgency ?? 'medium')
    setReach(data.reach)
    setLocalGroupId(data.localGroupId ? String(data.localGroupId) : '')
    setCity(data.city ?? '')
    savedCity.current = data.city ?? ''
    setChapterValue(data.nationalChapterId === null ? POOL : String(data.nationalChapterId))
    setTeamId(data.teamId ? String(data.teamId) : '')
    setDuration(data.estimatedDuration ?? '')
    setStartDate(toDateInputValue(data.startDate))
    setDurationDays(data.durationDays !== null ? String(data.durationDays) : '')
    setProjectDeadline(toDateInputValue(data.deadline))
    setSeekingHelp(data.isSeekingHelp ?? false)
    setAutoAccept(data.autoAcceptTasks)
    setAlwaysAsk(data.alwaysAskToJoin)
    setShowTimeline(data.showTimeline)
    setWantToOwn(data.ownerId === user?.id)
    setCanEdit(data.permissions.includes('project.edit'))
    setPermissionChecked(true)
  }, [projectData, initialized, user])

  // Seeds local editable copies of each task, without clobbering one mid-edit — a task
  // added or deleted elsewhere (or a save round-tripping through the server) should show
  // up or disappear, but a field the volunteer is still typing into shouldn't reset.
  useEffect(() => {
    if (!projectData?.tasks) return
    const tasks = projectData.tasks
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTaskDrafts((prev) => {
      const next: typeof prev = {}
      for (const t of tasks) {
        next[t.id] = prev[t.id] ?? { title: t.title, description: t.description ?? '' }
      }
      return next
    })
  }, [projectData?.tasks])

  const volunteerCreateMutation = useMutation(orpc.projects.create.mutationOptions())
  const adminCreateMutation = useMutation(orpc.admin.projects.create.mutationOptions())

  // The autosave line under the title: when the last save landed, or how to retry a failed one.
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
  const [retrySave, setRetrySave] = useState<(() => void) | null>(null)
  function saveSucceeded() {
    setLastSavedAt(new Date())
    setRetrySave(null)
  }
  function saveFailed<V>(mutate: (variables: V) => void, variables: V) {
    setRetrySave(() => () => mutate(variables))
  }

  const updateMutation = useMutation({
    ...orpc.projects.update.mutationOptions(),
    onSuccess: () => {
      saveSucceeded()
      queryClient.invalidateQueries({ queryKey: orpc.projects.getById.key() })
    },
    onError: (err: unknown, variables) => {
      toast(err instanceof Error ? err.message : 'Failed to save changes', 'error')
      saveFailed(updateMutation.mutate, variables)
    },
  })

  const deleteMutation = useMutation({
    ...orpc.projects.delete.mutationOptions(),
    onSuccess: () => router.push('/projects'),
    onError: (err: unknown) => {
      toast(err instanceof Error ? err.message : 'Failed to delete project', 'error')
      setShowDeleteProjectModal(false)
    },
  })

  const publishMutation = useMutation({
    ...orpc.projects.publishDraft.mutationOptions(),
    onSuccess: (_data, variables) => {
      toast(isOrgDraft ? 'Project published!' : 'Draft submitted for review!', 'success')
      setShowPublishModal(false)
      queryClient.invalidateQueries({ queryKey: orpc.projects.getById.key() })
      invalidateMyDrafts()
      const destination = isOrgDraft ? `/projects/${variables.id}` : '/dashboard#tab-projects'
      setTimeout(() => router.push(destination), 1500)
    },
    onError: (err: unknown) => {
      toast(err instanceof Error ? err.message : 'Failed to publish draft', 'error')
      setShowPublishModal(false)
    },
  })

  const deleteDraftMutation = useMutation({
    ...orpc.projects.deleteDraft.mutationOptions(),
    onSuccess: () => {
      toast('Draft deleted', 'success')
      invalidateMyDrafts()
      router.push(initialVariant === 'admin' || isOrgDraft ? '/admin/projects' : '/suggest')
    },
    onError: (err: unknown) => {
      toast(err instanceof Error ? err.message : 'Failed to delete draft', 'error')
      setShowDeleteDraftModal(false)
    },
  })

  const createTaskMutation = useMutation({
    ...orpc.projects.createTask.mutationOptions(),
    onSuccess: () => {
      saveSucceeded()
      queryClient.invalidateQueries({ queryKey: orpc.projects.getById.key() })
    },
    onError: (err: unknown, variables) => {
      toast(err instanceof Error ? err.message : 'Failed to create task', 'error')
      saveFailed(createTaskMutation.mutate, variables)
    },
  })

  const deleteTaskMutation = useMutation({
    ...orpc.projects.deleteTask.mutationOptions(),
    onSuccess: () => {
      saveSucceeded()
      queryClient.invalidateQueries({ queryKey: orpc.projects.getById.key() })
    },
    onError: (err: unknown, variables) => {
      toast(err instanceof Error ? err.message : 'Failed to delete task', 'error')
      saveFailed(deleteTaskMutation.mutate, variables)
    },
  })

  const updateTaskMutation = useMutation({
    ...orpc.projects.updateTask.mutationOptions(),
    onSuccess: () => {
      saveSucceeded()
      queryClient.invalidateQueries({ queryKey: orpc.projects.getById.key() })
    },
    onError: (err: unknown, variables) => {
      toast(err instanceof Error ? err.message : 'Failed to update task', 'error')
      saveFailed(updateTaskMutation.mutate, variables)
    },
  })

  const isSaving =
    creatingDraft ||
    updateMutation.isPending ||
    updateTaskMutation.isPending ||
    createTaskMutation.isPending ||
    deleteTaskMutation.isPending

  function buildCreatePayload(): CreateProjectInput {
    const local = reach === 'LOCAL' && localGroupId !== ''
    const inCity = reach === 'CITY' && city.trim() !== ''
    return {
      title: title.trim() || 'Untitled draft',
      description: description.trim(),
      projectType: projectType || null,
      timeCommitmentHoursPerWeek: hoursPerWeek ? Number(hoursPerWeek) : null,
      urgency,
      // An in-person project in a group or town is only one once it names the place.
      reach: local || inCity || (reach !== 'LOCAL' && reach !== 'CITY') ? reach : 'NATIONWIDE',
      localGroupId: local ? Number(localGroupId) : null,
      city: inCity ? city.trim() : null,
      ...(isGlobal && chapterValue !== ''
        ? { chapterId: chapterValue === POOL ? null : Number(chapterValue) }
        : {}),
      teamId: teamId ? Number(teamId) : null,
      estimatedDuration: duration.trim() || null,
      collaborationLink: collaborationLink.trim() || null,
      startDate: fromDateInputValue(startDate),
      durationDays: durationDays ? parseInt(durationDays, 10) : null,
      skillIds: skills.map((s) => s.skillId),
      skillRequiredMap: Object.fromEntries(skills.map((s) => [s.skillId, true])),
      isSeekingHelp: seekingHelp,
      wantToOwn,
      tasks: [],
      saveAsDraft: true,
    }
  }

  // The /suggest and /admin/projects list pages cache their own "My Drafts" query — stale
  // after this component creates, publishes, or deletes a draft unless told to refetch.
  function invalidateMyDrafts() {
    queryClient.invalidateQueries({ queryKey: orpc.projects.myDrafts.key() })
    queryClient.invalidateQueries({ queryKey: orpc.admin.projects.myDrafts.key() })
  }

  // Creates the project the first time it's needed: once enough is written (see the autosave
  // effect below), or when the first task is added (a task needs a parent project id). A no-op
  // once an id already exists. A draft made this way leaves the form as it is, on screen, and
  // only moves the address to the edit page, so nothing jumps under the volunteer's cursor.
  async function ensureProjectExists(): Promise<number | null> {
    if (projectId !== undefined) return projectId
    // The timer and an Add task click can both reach here before the first create lands.
    if (creation.current) return creation.current
    setCreatingDraft(true)
    setAutosaveError(null)
    const mutation = initialVariant === 'admin' ? adminCreateMutation : volunteerCreateMutation
    const sent = buildCreatePayload()
    creation.current = mutation
      .mutateAsync(sent)
      .then((result) => {
        setProjectId(result.id)
        // What is on screen is the truth; the copy just saved must not overwrite it.
        setInitialized(true)
        setPermissionChecked(true)
        window.history.replaceState(null, '', `/projects/${result.id}/edit`)
        invalidateMyDrafts()
        // Edits made while the create was in flight had no project to save to.
        const patch = changedSince(
          sent,
          latestPayload.current as CreateProjectInput,
          latestUserId.current ?? result.creatorId,
        )
        if (patch) updateMutation.mutate({ id: result.id, ...patch })
        return result.id
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'Failed to save draft'
        toast(message, 'error')
        setAutosaveError(message)
        return null
      })
      .finally(() => {
        creation.current = null
        setCreatingDraft(false)
      })
    return creation.current
  }

  const readyToAutosave =
    projectId === undefined &&
    (title.trim().length >= AUTOSAVE_MIN_TITLE ||
      description.trim().length >= AUTOSAVE_MIN_DESCRIPTION)
  // Every field goes into the draft as it stands when the timer fires, so the timer restarts on
  // any change to the payload, not just the two fields that start it.
  const autosavePayloadKey = JSON.stringify(buildCreatePayload())
  // What a create would send now, for comparing with what an in-flight create did send, and
  // who is signed in now: the create can start before the session has loaded.
  const latestPayload = useRef<CreateProjectInput | null>(null)
  const latestUserId = useRef<number | undefined>(undefined)
  useEffect(() => {
    latestPayload.current = buildCreatePayload()
    latestUserId.current = user?.id
  })
  useEffect(() => {
    if (!readyToAutosave || creatingDraft || autosaveError) return
    const timer = setTimeout(() => void ensureProjectExists(), AUTOSAVE_DELAY_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyToAutosave, creatingDraft, autosaveError, autosavePayloadKey])

  // Adding a task cancels in-flight reads of the project, this one among them, so a cancelled
  // read is made again; a few times only, as leaving the page cancels it too.
  async function readFresh(id: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await queryClient.fetchQuery({
          ...orpc.projects.getById.queryOptions({ input: { id } }),
          staleTime: 0,
        })
      } catch (err: unknown) {
        if (!isCancelledError(err) || attempt === READ_ATTEMPTS) throw err
      }
    }
  }

  // An org-proposed (or template-originated) draft still needs at least one task before it
  // publishes straight live — see the self-publish gate in server/routers/projects.ts. A
  // volunteer's own proposal has no such gate: tasks come later, once it's approved. The count
  // is read fresh: just after a first task is added, the cached project can still be the copy
  // loaded before it existed.
  async function handleOpenPublishModal() {
    if (projectId === undefined && !title.trim()) {
      toast('A title is required, even for a draft.', 'error')
      return
    }
    let tasks = 0
    if (projectId !== undefined) {
      try {
        tasks = (await readFresh(projectId)).tasks.length
      } catch (err: unknown) {
        toast(err instanceof Error ? err.message : 'Failed to load project', 'error')
        return
      }
    }
    if (tasks === 0 && isOrgDraft) {
      setSubmitWithoutTasks(true)
      return
    }
    if (projectId === undefined) {
      const id = await ensureProjectExists()
      if (id === null) return
    }
    setShowPublishModal(true)
  }

  async function handleAddTask(task: NewTask): Promise<boolean> {
    if (projectId === undefined && !title.trim()) {
      toast('A title is required, even for a draft.', 'error')
      return false
    }
    const id = await ensureProjectExists()
    if (id === null) return false
    try {
      await createTaskMutation.mutateAsync({ projectId: id, ...task })
      // When the draft was just created, its first getById fetch can still be in flight here,
      // possibly having read the project before the task landed. Invalidating alone would not
      // refetch an in-flight initial load, so cancel it first.
      await queryClient.cancelQueries({ queryKey: orpc.projects.getById.key() })
      void queryClient.invalidateQueries({ queryKey: orpc.projects.getById.key() })
      return true
    } catch {
      // createTaskMutation's onError already toasted.
      return false
    }
  }

  // Saves a task's title/description on blur, only if it actually changed from what's
  // currently persisted — otherwise every click into and out of a field would fire a
  // mutation.
  function handleTaskFieldBlur(
    projectId: number,
    task: { id: number; title: string; description: string | null },
  ) {
    const draft = taskDrafts[task.id]
    if (!draft || !draft.title.trim()) return
    const newTitle = draft.title.trim()
    const newDescription = draft.description.trim()
    if (newTitle === task.title && newDescription === (task.description ?? '')) return
    updateTaskMutation.mutate({
      projectId,
      taskId: task.id,
      data: { title: newTitle, description: newDescription || null },
    })
  }

  // Commits a single changed field once a project id exists — a no-op in new mode, where
  // fields just live in local state until the project is created.
  function commitField(patch: FieldPatch) {
    if (projectId === undefined) return
    updateMutation.mutate({ id: projectId, ...patch })
  }

  if (projectId !== undefined && loadingProject && !initialized) {
    return <div className="text-center py-10 text-text-light">Loading project…</div>
  }

  return (
    <>
      {projectId !== undefined && projectData && (
        <ChangesRequestedBanner
          projectId={projectId}
          requests={projectData.reviewRequests}
          canResubmit={
            user !== null &&
            (projectData.ownerId === user.id || projectData.proposedById === user.id)
          }
        />
      )}
      {(projectId === undefined || canEdit) && (
        <P role="status" className="text-sm text-text-light mt-0 mb-4">
          {isSaving ? (
            'Saving…'
          ) : autosaveError ? (
            <>
              <span className="text-error">Couldn&apos;t save.</span>{' '}
              <button
                type="button"
                className="underline cursor-pointer"
                onClick={() => setAutosaveError(null)}
              >
                Retry
              </button>
            </>
          ) : retrySave ? (
            <>
              <span className="text-error">Couldn&apos;t save.</span>{' '}
              <button type="button" className="underline cursor-pointer" onClick={retrySave}>
                Retry
              </button>
            </>
          ) : projectId === undefined ? (
            'Your draft saves automatically as you write.'
          ) : lastSavedAt ? (
            `Changes save automatically. Last saved ${lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
          ) : (
            'Changes save automatically.'
          )}
        </P>
      )}

      {isSaving && (
        <div
          aria-hidden="true"
          className="bg-surface border-brand-border text-text-light fixed bottom-4 left-6 max-lg:bottom-[calc(4.5rem+env(safe-area-inset-bottom))] lg:left-[17.5rem] z-[150] flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg"
        >
          <span
            aria-hidden="true"
            className="border-primary inline-block h-4 w-4 animate-spin rounded-full border-2 border-t-transparent"
          />
          Autosaving
        </div>
      )}

      {permissionChecked && !canEdit && (
        <div
          role="alert"
          className="flex items-center gap-3 p-4 rounded-lg mb-4 bg-red-100 text-red-800 border border-red-300 dark:bg-red-900 dark:text-red-300 dark:border-red-600"
        >
          You do not have permission to edit this project.
        </div>
      )}

      <div className={`${SECTION_CARD} mb-4 overflow-hidden wrap-break-word`}>
        <div className="mb-5">
          <FormLabel htmlFor="project-title" required>
            Project title
          </FormLabel>
          <Input
            id="project-title"
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value)
            }}
            onBlur={() => {
              const next = title.trim()
              if (!next || next === (projectData?.title ?? '')) return
              commitField({ title: next })
            }}
            disabled={!canEdit}
            required
            placeholder="A clear, descriptive name for the project"
          />
          {isDraft && (projectData?.templateOriginId ?? null) !== null && (
            <P className="text-text-light mt-1 text-sm">
              Copied from a template — adjust the title so it&apos;s clear which local group or
              setting this copy is for.
            </P>
          )}
        </div>

        <div className="mb-5">
          <FormLabel htmlFor="project-description" required>
            Description
          </FormLabel>
          <DescriptionTips />
          <Textarea
            id="project-description"
            rows={6}
            value={description}
            onChange={(e) => {
              setDescription(e.target.value)
            }}
            onBlur={() => {
              const next = description.trim()
              if (next === (projectData?.description ?? '')) return
              commitField({ description: next })
            }}
            disabled={!canEdit}
            required
            placeholder="Describe the project: goals, approach, what success looks like, and what kind of help is needed."
          />
          <P className="text-sm text-text-light mt-1">
            The more detail you provide, the easier it is to find the right contributors and get
            started.
          </P>
        </div>

        {(canTriage || !isSkeleton) && (
          <div className="mb-5">
            <FilterDropdown
              id="project-type"
              label="Project type"
              ariaLabel="Select project type"
              value={projectType}
              options={PROJECT_TYPES}
              onChange={(v) => {
                setProjectType(v)
                commitField({ projectType: v || null })
              }}
            />
            <P className="text-sm text-text-light mt-1">
              This helps contributors understand the commitment involved
            </P>
          </div>
        )}

        {(canTriage || !isSkeleton) && (
          <div className="grid grid-cols-2 gap-5 mb-5 max-[600px]:grid-cols-1">
            {!isSkeleton && (
              <div>
                <FormLabel htmlFor="total-hours">Total hours (estimate)</FormLabel>
                <Input
                  id="total-hours"
                  type="number"
                  min={1}
                  placeholder="e.g., 40"
                  value={totalHours}
                  onChange={(e) => setTotalHours(e.target.value)}
                  onBlur={() => {
                    const next = totalHours ? Number(totalHours) : null
                    if (next === (projectData?.estimatedTotalHours ?? null)) return
                    commitField({ estimatedTotalHours: next })
                  }}
                  disabled={!canEdit}
                />
                <P className="text-sm text-text-light mt-1">
                  Roughly how many hours the whole project will take, across everyone
                </P>
              </div>
            )}

            {!isSkeleton && (
              <div>
                <FormLabel htmlFor="hours-per-week">Hours per week</FormLabel>
                <Input
                  id="hours-per-week"
                  type="number"
                  min={1}
                  max={40}
                  placeholder="e.g., 5"
                  value={hoursPerWeek}
                  onChange={(e) => {
                    setHoursPerWeek(e.target.value)
                  }}
                  onBlur={() => {
                    const next = hoursPerWeek ? Number(hoursPerWeek) : null
                    if (next === (projectData?.timeCommitmentHoursPerWeek ?? null)) return
                    commitField({ timeCommitmentHoursPerWeek: next })
                  }}
                  disabled={!canEdit}
                />
                <P className="text-sm text-text-light mt-1">
                  Minimum time commitment for project members
                </P>
              </div>
            )}

            {canTriage && (
              <div>
                <FilterDropdown
                  id="urgency"
                  label="Priority"
                  ariaLabel="Select priority"
                  value={urgency}
                  options={PRIORITY_OPTIONS}
                  onChange={(v) => {
                    setUrgency(v)
                    commitField({ urgency: v })
                  }}
                />
              </div>
            )}
          </div>
        )}

        {!isSkeleton && ['sprint', 'container'].includes(projectType) && (
          <div className="mb-5">
            <FormLabel htmlFor="duration">Estimated duration</FormLabel>
            <Input
              id="duration"
              type="text"
              placeholder="e.g., 6 weeks, 2 months"
              value={duration}
              onChange={(e) => {
                setDuration(e.target.value)
              }}
              onBlur={() => {
                const next = duration.trim()
                if (next === (projectData?.estimatedDuration ?? '')) return
                commitField({ estimatedDuration: next })
              }}
              disabled={!canEdit}
            />
            <P className="text-sm text-text-light mt-1">
              Roughly how long do you expect this to take?
            </P>
          </div>
        )}

        {isGlobal && (
          <div className="mb-5">
            <FilterDropdown
              id="project-chapter"
              label="Chapter"
              ariaLabel="Select chapter"
              value={chapterValue}
              placeholderLabel="Holding pool"
              options={[
                ...chapters.map((c) => ({ value: String(c.id), label: c.name })),
                { value: POOL, label: 'Holding pool' },
              ]}
              onChange={(v) => {
                setChapterValue(v)
                setLocalGroupId('')
                setCity('')
                savedCity.current = ''
                if (reach === 'LOCAL' || reach === 'CITY') setReach('NATIONWIDE')
                commitField({ chapterId: v === POOL ? null : Number(v) })
              }}
              searchable
            />
            <P className="text-sm text-text-light mt-1">
              Only its chapter&apos;s members see a project.
            </P>
          </div>
        )}

        <div className="mb-5">
          <FilterDropdown
            id="reach"
            label="Where"
            ariaLabel="Select whether the project happens online or in person"
            value={mode(reach)}
            placeholderLabel="Online or in person?"
            options={MODE_OPTIONS}
            onChange={(v) => {
              if (v === mode(reach)) return
              const next = v === 'online' ? 'REMOTE' : 'NATIONWIDE'
              setReach(next)
              commitField({ reach: next, localGroupId: null, city: null })
            }}
          />
          {reach === 'COUNTRY_WIDE' && (
            <P role="status" className="text-sm text-warning-text mt-1">
              This project says &ldquo;across the country&rdquo;, which doesn&apos;t say whether it
              happens online or in person. Choose one.
            </P>
          )}
        </div>

        {mode(reach) === 'in_person' && (
          <div className="mb-5">
            <FilterDropdown
              id="in-person-place"
              label="Where in person"
              ariaLabel="Select where in person"
              value={reach}
              options={IN_PERSON_OPTIONS.filter(
                (o) => o.value !== 'LOCAL' || chapterGroups.length > 0,
              )}
              onChange={(v) => {
                setReach(v)
                // A project in a group or town is saved once it names the place.
                if (v === 'NATIONWIDE') {
                  commitField({ reach: v, localGroupId: null, city: null })
                } else if (v === 'CITY' && city.trim() !== '') {
                  savedCity.current = city.trim()
                  commitField({ reach: v, city: city.trim(), localGroupId: null })
                }
              }}
            />
          </div>
        )}

        {reach === 'CITY' && (
          <div className="mb-5">
            <FormLabel htmlFor="project-city">Town or city</FormLabel>
            <Input
              id="project-city"
              value={city}
              maxLength={100}
              onChange={(e) => setCity(e.target.value)}
              onBlur={() => {
                const next = city.trim()
                if (next === '') setCity(savedCity.current)
                if (next === '' || (projectData?.reach === 'CITY' && next === savedCity.current))
                  return
                savedCity.current = next
                commitField({ reach: 'CITY', city: next, localGroupId: null })
              }}
              disabled={!canEdit}
            />
          </div>
        )}

        {reach === 'LOCAL' && (
          <div className="mb-5">
            <FilterDropdown
              id="local-group"
              label="Local group"
              ariaLabel="Select local group"
              value={localGroupId}
              placeholderLabel="Choose a local group"
              options={chapterGroups.map((g) => ({ value: String(g.id), label: g.name }))}
              onChange={(v) => {
                setLocalGroupId(v)
                commitField({ reach: 'LOCAL', localGroupId: Number(v), city: null })
              }}
              searchable
            />
            <P className="text-sm text-text-light mt-1">
              <a href="/suggest-local-group" className="underline">
                Don&apos;t see your group? Suggest one.
              </a>
            </P>
          </div>
        )}

        {teamOptions.length > 0 && (
          <div className="mb-5">
            <FilterDropdown
              id="team"
              label="Team"
              ariaLabel="Select team"
              value={teamId}
              options={[
                { value: '', label: 'No team: visible to everyone' },
                ...teamOptions.map((t) => ({ value: String(t.id), label: t.name })),
              ]}
              onChange={(v) => {
                setTeamId(v)
                commitField({ teamId: v ? Number(v) : null })
              }}
              searchable
            />
            <P className="text-sm text-text-light mt-1">
              Assigning a team restricts visibility to that team, plus the owner and proposer.
            </P>
          </div>
        )}

        {/* Timeline fields, for every project type once it is past being a proposal; a proposal
            is asked only for its deadline. */}
        {(!isSkeleton || projectId !== undefined) && (
          <div className="mb-5 flex flex-wrap gap-3">
            {!isSkeleton && (
              <>
                <div>
                  <FormLabel htmlFor="project-start-date">Start date</FormLabel>
                  <Input
                    id="project-start-date"
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    onBlur={() => {
                      if (toDateInputValue(projectData?.startDate) === startDate) return
                      commitField({ startDate: fromDateInputValue(startDate) })
                    }}
                    disabled={!canEdit}
                  />
                </div>
                <div>
                  <FormLabel htmlFor="project-duration-days">Duration (days)</FormLabel>
                  <Input
                    id="project-duration-days"
                    type="number"
                    min="1"
                    step="1"
                    placeholder="from tasks"
                    value={durationDays}
                    onChange={(e) => setDurationDays(e.target.value)}
                    onBlur={() => {
                      const next = durationDays ? parseInt(durationDays, 10) : null
                      if (next === (projectData?.durationDays ?? null)) return
                      commitField({ durationDays: next })
                    }}
                    disabled={!canEdit}
                    className="w-30"
                  />
                </div>
              </>
            )}
            {/* The deadline is the owner's promise, so it waits until the project exists and is
              set by its owner or an admin; the server holds the same line. */}
            {projectId !== undefined && (
              <div>
                <FormLabel htmlFor="project-deadline">Deadline (optional)</FormLabel>
                <Input
                  id="project-deadline"
                  type="date"
                  value={projectDeadline}
                  onChange={(e) => setProjectDeadline(e.target.value)}
                  onBlur={() => {
                    if (toDateInputValue(projectData?.deadline) === projectDeadline) return
                    commitField({ deadline: fromDateInputValue(projectDeadline) })
                  }}
                  disabled={!canEditOwnerFields}
                />
              </div>
            )}
            {!isSkeleton && (
              <P className="text-text-light basis-full text-sm">
                Used by the timeline view. Leave the duration empty to have the project span its own
                tasks. The deadline is the date the whole project should be done by; the timeline
                shows how far the plan lands from it.
              </P>
            )}
            {!isSkeleton && projectId !== undefined && (
              <div className="basis-full">
                <Checkbox
                  checked={showTimeline}
                  onChange={(e) => {
                    setShowTimeline(e.target.checked)
                    commitField({ showTimeline: e.target.checked })
                  }}
                  disabled={!canEditOwnerFields}
                >
                  Show timeline
                </Checkbox>
                <P className="text-sm text-text-light mt-1 mb-0">
                  Adds a Timeline tab to the project page, where anyone who can see the project can
                  follow the plan.
                </P>
              </div>
            )}
          </div>
        )}

        <div className="mb-5">
          <FormLabel htmlFor="collaboration-link">Collaboration doc / link (optional)</FormLabel>
          <Input
            id="collaboration-link"
            type="url"
            placeholder="e.g., https://docs.google.com/…"
            value={collaborationLink}
            onChange={(e) => {
              setCollaborationLink(e.target.value)
            }}
            onBlur={() => {
              const next = collaborationLink.trim()
              if (next === (projectData?.collaborationLink ?? '')) return
              commitField({ collaborationLink: next || null })
            }}
            disabled={!canEdit}
          />
          <P className="text-sm text-text-light mt-1">
            A link (starting with https://) to a planning doc or workspace
          </P>
        </div>

        {!isSkeleton && (
          <div className="mb-5">
            <FormLabel>Skills needed</FormLabel>
            <P className="text-sm text-text-light mt-0 mb-2">
              What skills would be helpful for this project?
            </P>
            <SkillPicker
              value={skills}
              onChange={
                canEdit
                  ? (next) => {
                      setSkills(next)
                      commitField({
                        skillIds: next.map((s) => s.skillId),
                        skillRequiredMap: Object.fromEntries(next.map((s) => [s.skillId, true])),
                      })
                    }
                  : () => {}
              }
            />
          </div>
        )}

        <div className="mb-5">
          <P className="font-medium mb-2">This project needs:</P>
          <div className="flex flex-col gap-2">
            <Checkbox
              checked={seekingHelp}
              onChange={(e) => {
                setSeekingHelp(e.target.checked)
                commitField({ isSeekingHelp: e.target.checked })
              }}
              disabled={!canEdit}
            >
              Help / contributors
            </Checkbox>
          </div>
        </div>

        {projectId !== undefined && (
          <div className="mb-5">
            <P className="font-medium mb-2">Finished tasks:</P>
            <Checkbox
              checked={autoAccept}
              onChange={(e) => {
                setAutoAccept(e.target.checked)
                commitField({ autoAcceptTasks: e.target.checked })
              }}
              disabled={!canEdit}
            >
              Accept submitted work automatically
            </Checkbox>
            <P className="text-sm text-text-light mt-1 mb-0">
              Helpers always say what they did. Turn this off to check each task before it counts as
              done.
            </P>
            <P className="font-medium mt-4 mb-2">Joining:</P>
            <Checkbox
              checked={alwaysAsk}
              onChange={(e) => {
                setAlwaysAsk(e.target.checked)
                commitField({ alwaysAskToJoin: e.target.checked })
              }}
              disabled={!canEdit}
            >
              Always ask me
            </Checkbox>
            <P className="text-sm text-text-light mt-1 mb-0">
              Volunteers on fast track start tasks straight away and tell you after. Turn this on to
              have everyone wait for you to accept them.
            </P>
          </div>
        )}

        {/* Ownership is only settable here while it's still a draft. Once live, it's
            changed from the project page's owner menu instead. */}
        {isDraft && (
          <div className="mb-5">
            <P className="font-medium mb-2">Project ownership:</P>
            <div className="flex flex-col gap-2">
              <Radio
                name="ownership"
                checked={!wantToOwn}
                onChange={() => {
                  setWantToOwn(false)
                  commitField({ assigneeId: null })
                }}
                disabled={!canEdit}
              >
                This project needs an owner / lead
              </Radio>
              <Radio
                name="ownership"
                checked={wantToOwn}
                onChange={() => {
                  setWantToOwn(true)
                  commitField({ assigneeId: user?.id ?? null })
                }}
                disabled={!canEdit}
              >
                <span>
                  <strong>I want to lead this project</strong> &mdash; I&apos;ll be the owner and
                  coordinate the work
                </span>
              </Radio>
            </div>
          </div>
        )}

        {isDraft && canEdit && (
          <div className="mb-5">
            {isSkeleton ? (
              <>
                <FormLabel>Rough outline (optional)</FormLabel>
                <P className="text-sm text-text-light mt-0 mb-2">
                  If you have the main steps in mind, list them as short titles. Once the project is
                  approved, you turn them into tasks with dates, effort and helpers.
                </P>
              </>
            ) : (
              <>
                <FormLabel required={isOrgDraft}>Tasks</FormLabel>
                <P className="text-sm text-text-light mt-0 mb-2">
                  Break the project into concrete tasks. This helps contributors understand the
                  scope and gives them something to pick up.
                </P>
              </>
            )}
            {submitWithoutTasks && taskCount === 0 && (
              <P role="alert" className="text-sm text-error mt-0 mb-2">
                Add at least one task before submitting.
              </P>
            )}
            {projectId !== undefined &&
              projectData?.tasks.map((task) => {
                const draft = taskDrafts[task.id] ?? {
                  title: task.title,
                  description: task.description ?? '',
                }
                return (
                  <DraftTaskRow
                    key={task.id}
                    id={task.id}
                    savedTitle={task.title}
                    draft={draft}
                    outline={isSkeleton}
                    onChange={(next) => setTaskDrafts((prev) => ({ ...prev, [task.id]: next }))}
                    onBlur={() => handleTaskFieldBlur(projectId, task)}
                    onDelete={() => setDeleteTaskTarget({ projectId, taskId: task.id })}
                    deleting={deleteTaskMutation.isPending}
                  />
                )
              })}
            <NewTaskForm
              onCreate={handleAddTask}
              pending={creatingDraft || createTaskMutation.isPending}
              submitLabel={isSkeleton ? 'Add to outline' : 'Add task'}
              pendingLabel="Adding…"
              allowQuickTask={false}
              outline={isSkeleton}
            />
          </div>
        )}

        {isDraft && !isOrgDraft && (
          <div className="flex items-center gap-3 p-4 rounded-lg mb-5 bg-blue-100 text-blue-800 border border-blue-300 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-600">
            Your project will be reviewed by PauseAI team leads before being published. We&apos;ll
            reach out if we have questions or suggestions.
          </div>
        )}

        <div className="flex gap-3 flex-wrap">
          {projectId === undefined && (
            <Button type="button" onClick={handleOpenPublishModal} disabled={creatingDraft}>
              {isOrgDraft ? 'Publish' : 'Submit'}
            </Button>
          )}

          {projectId === undefined && (
            <Button
              type="button"
              variant="secondary"
              onClick={props.onCancel ?? (() => router.back())}
            >
              Cancel
            </Button>
          )}

          {projectId !== undefined && !isDraft && (
            <Button href={`/projects/${projectId}`} variant="secondary">
              View project
            </Button>
          )}

          {projectId !== undefined && isDraft && canPublishDraft && (
            <Button
              type="button"
              onClick={handleOpenPublishModal}
              disabled={publishMutation.isPending}
            >
              {isOrgDraft ? 'Publish' : 'Submit'}
            </Button>
          )}

          {projectId !== undefined && isDraft && canPublishDraft && (
            <Button
              type="button"
              variant="danger"
              onClick={() => setShowDeleteDraftModal(true)}
              disabled={deleteDraftMutation.isPending}
            >
              Delete draft
            </Button>
          )}

          {projectId !== undefined &&
            projectData?.permissions.includes('project.delete') &&
            !isDraft && (
              <Button
                type="button"
                variant="danger"
                onClick={() => setShowDeleteProjectModal(true)}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending ? 'Deleting…' : 'Delete project'}
              </Button>
            )}
        </div>
      </div>

      {/* An org/template draft only opens this once it has a task, so the draft does too; a
          volunteer's own proposal has a draft by the time this can open regardless. */}
      {projectId !== undefined && (
        <Modal
          id="confirm-publish-draft"
          title={isOrgDraft ? 'Publish this project?' : 'Submit draft for review?'}
          isOpen={showPublishModal}
          onClose={() => setShowPublishModal(false)}
        >
          <P>
            {isOrgDraft ? (
              <>
                This will publish <strong className="italic">{title || 'this project'}</strong>{' '}
                immediately. It will be visible to volunteers straight away.
              </>
            ) : (
              <>
                This will submit <strong className="italic">{title || 'this project'}</strong> to
                PauseAI team leads for review.
              </>
            )}
          </P>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setShowPublishModal(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => publishMutation.mutate({ id: projectId })}
              disabled={publishMutation.isPending}
            >
              {isOrgDraft
                ? publishMutation.isPending
                  ? 'Publishing…'
                  : 'Publish'
                : publishMutation.isPending
                  ? 'Submitting…'
                  : 'Submit for review'}
            </Button>
          </div>
        </Modal>
      )}

      {projectId !== undefined && (
        <>
          <ConfirmDialog
            id="confirm-delete-project"
            title="Delete this project?"
            isOpen={showDeleteProjectModal}
            body={
              <P>
                This will permanently delete{' '}
                <strong className="italic">{title || 'this project'}</strong>, including its tasks,
                comments, and interest history. This cannot be undone.
              </P>
            }
            confirmLabel="Delete project"
            busyLabel="Deleting…"
            danger
            busy={deleteMutation.isPending}
            onConfirm={() => deleteMutation.mutate({ id: projectId })}
            onClose={() => setShowDeleteProjectModal(false)}
          />

          <ConfirmDialog
            id="confirm-delete-draft"
            title="Delete this draft?"
            isOpen={showDeleteDraftModal}
            body={
              <P>
                This will permanently delete{' '}
                <strong className="italic">{title || 'this draft'}</strong>, including any tasks
                you&apos;ve added. This cannot be undone.
              </P>
            }
            confirmLabel="Delete draft"
            busyLabel="Deleting…"
            danger
            busy={deleteDraftMutation.isPending}
            onConfirm={() => deleteDraftMutation.mutate({ id: projectId })}
            onClose={() => setShowDeleteDraftModal(false)}
          />
        </>
      )}

      {deleteTaskTarget && (
        <ConfirmDialog
          id="confirm-delete-editor-task"
          title={isSkeleton ? 'Remove this outline item?' : 'Delete this task?'}
          isOpen
          body="The task and anything posted on it are removed. This cannot be undone."
          confirmLabel={isSkeleton ? 'Remove' : 'Delete task'}
          busyLabel="Deleting…"
          danger
          busy={deleteTaskMutation.isPending}
          onConfirm={() => {
            deleteTaskMutation.mutate(deleteTaskTarget)
            setDeleteTaskTarget(null)
          }}
          onClose={() => setDeleteTaskTarget(null)}
        />
      )}
    </>
  )
}
