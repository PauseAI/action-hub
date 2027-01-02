import { authRouter } from './routers/auth'
import { skillsRouter } from './routers/skills'
import { projectsRouter } from './routers/projects'
import { volunteersRouter } from './routers/volunteers'
import { dashboardRouter } from './routers/dashboard'
import { notificationsRouter } from './routers/notifications'
import { messagesRouter } from './routers/messages'
import { contactsRouter } from './routers/contacts'
import { bugReportsRouter } from './routers/bugReports'
import { chaptersRouter } from './routers/chapters'
import { countriesRouter } from './routers/countries'
import { chapterTransfersRouter } from './routers/chapterTransfers'
import { localGroupsRouter } from './routers/localGroups'
import { localGroupSuggestionsRouter } from './routers/localGroupSuggestions'
import { actionPointsRouter } from './routers/actionPoints'
import { meetingsRouter } from './routers/meetings'
import { teamsRouter } from './routers/teams'
import { teamSuggestionsRouter } from './routers/teamSuggestions'
import { requestsRouter } from './routers/requests'
import { dependenciesRouter } from './routers/dependencies'
import { scheduleRouter } from './routers/schedule'
import { projectPortingRouter } from './routers/projectPorting'
import { templatesRouter } from './routers/templates'
import { workItemCommentsRouter } from './routers/workItemComments'
import { bugReportCommentsRouter } from './routers/bugReportComments'
import { myRouter } from './routers/my'
import { accountMergesRouter } from './routers/accountMerges'
import { requiredActionsRouter } from './routers/requiredActions'
import { firstStepsRouter } from './routers/firstSteps'
import { privacyRouter } from './routers/privacy'
import { profilePicturesRouter } from './routers/profilePictures'
import { contactRouter } from './routers/contact'
import { adminApplicationsRouter } from './routers/admin/applications'
import { adminVolunteersRouter } from './routers/admin/volunteers'
import { adminRequiredActionsRouter } from './routers/admin/requiredActions'
import { adminUnconfirmedEmailsRouter } from './routers/admin/unconfirmedEmails'
import { adminNotesRouter } from './routers/admin/notes'
import { adminProjectsRouter } from './routers/admin/projects'
import { adminSkillsRouter } from './routers/admin/skills'
import { adminSkillCategoriesRouter } from './routers/admin/skillCategories'
import { adminLocalGroupsRouter } from './routers/admin/localGroups'
import { adminTeamsRouter } from './routers/admin/teams'
import { adminBugReportsRouter } from './routers/admin/bugReports'
import { adminApiTokensRouter } from './routers/admin/apiTokens'
import { adminAdminsRouter } from './routers/admin/admins'
import { adminChaptersRouter } from './routers/admin/chapters'
import { adminCountriesRouter } from './routers/admin/countries'
import { adminFirstStepsRouter } from './routers/admin/firstSteps'
import { adminPlatformSettingsRouter } from './routers/admin/platformSettings'
import { adminStatsRouter } from './routers/admin/stats'
import { adminTriageRouter } from './routers/admin/triage'
import { adminInterestsRouter } from './routers/admin/interests'
import { adminEmailPreviewRouter } from './routers/admin/emailPreview'
import { adminRejectedApplicationsRouter } from './routers/admin/rejectedApplications'
import { adminCronRunsRouter } from './routers/admin/cronRuns'
import { adminOverviewRouter } from './routers/admin/overview'
import { adminNotificationsRouter } from './routers/admin/notifications'
import { adminJournalistOutreachRouter } from './routers/admin/journalistOutreach'
import { journalistOutreachRouter } from './routers/journalistOutreach'
import { versionRouter } from './routers/version'
import { maintenanceRouter } from './routers/maintenance'
import { callsRouter } from './routers/calls'
import { claudeRouter } from './routers/claude'
import { countryProfilesRouter } from './routers/countryProfiles'
import { opportunityEmailsRouter } from './routers/opportunityEmails'
import { opportunitiesRouter } from './routers/opportunities'
import { adminOpportunitiesRouter } from './routers/admin/opportunities'
import { onboardingRouter } from './routers/onboarding'
import { adminOrganisersRouter } from './routers/admin/organisers'
import { adminCoordinatorsRouter } from './routers/admin/coordinators'

export const appRouter = {
  auth: authRouter,
  skills: skillsRouter,
  projects: { ...projectsRouter, ...projectPortingRouter },
  templates: templatesRouter,
  volunteers: volunteersRouter,
  dashboard: dashboardRouter,
  notifications: notificationsRouter,
  messages: messagesRouter,
  contacts: contactsRouter,
  bugReports: bugReportsRouter,
  bugReportComments: bugReportCommentsRouter,
  chapters: chaptersRouter,
  countries: countriesRouter,
  chapterTransfers: chapterTransfersRouter,
  localGroups: localGroupsRouter,
  localGroupSuggestions: localGroupSuggestionsRouter,
  teams: teamsRouter,
  meetings: meetingsRouter,
  actionPoints: actionPointsRouter,
  teamSuggestions: teamSuggestionsRouter,
  requests: requestsRouter,
  dependencies: dependenciesRouter,
  schedule: scheduleRouter,
  workItemComments: workItemCommentsRouter,
  my: myRouter,
  requiredActions: requiredActionsRouter,
  firstSteps: firstStepsRouter,
  accountMerges: accountMergesRouter,
  privacy: privacyRouter,
  profilePictures: profilePicturesRouter,
  contact: contactRouter,
  version: versionRouter,
  maintenance: maintenanceRouter,
  journalistOutreach: journalistOutreachRouter,
  calls: callsRouter,
  claude: claudeRouter,
  onboarding: onboardingRouter,
  opportunities: opportunitiesRouter,
  opportunityEmails: opportunityEmailsRouter,
  countryProfiles: countryProfilesRouter,
  admin: {
    coordinators: adminCoordinatorsRouter,
    organisers: adminOrganisersRouter,
    opportunities: adminOpportunitiesRouter,
    journalistOutreach: adminJournalistOutreachRouter,
    applications: adminApplicationsRouter,
    volunteers: adminVolunteersRouter,
    notes: adminNotesRouter,
    projects: adminProjectsRouter,
    skills: adminSkillsRouter,
    skillCategories: adminSkillCategoriesRouter,
    localGroups: adminLocalGroupsRouter,
    teams: adminTeamsRouter,
    bugReports: adminBugReportsRouter,
    apiTokens: adminApiTokensRouter,
    admins: adminAdminsRouter,
    chapters: adminChaptersRouter,
    countries: adminCountriesRouter,
    firstSteps: adminFirstStepsRouter,
    requiredActions: adminRequiredActionsRouter,
    unconfirmedEmails: adminUnconfirmedEmailsRouter,
    platformSettings: adminPlatformSettingsRouter,
    stats: adminStatsRouter,
    triage: adminTriageRouter,
    interests: adminInterestsRouter,
    emailPreview: adminEmailPreviewRouter,
    rejectedApplications: adminRejectedApplicationsRouter,
    cronRuns: adminCronRunsRouter,
    overview: adminOverviewRouter,
    notifications: adminNotificationsRouter,
  },
}

export type AppRouter = typeof appRouter
