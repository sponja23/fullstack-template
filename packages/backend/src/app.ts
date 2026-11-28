import type { Auth } from "./auth/factory.ts";
import type { Database } from "./db/factory.ts";
import { TransactionRunner } from "./db/transaction.ts";
import { apiKeyUserRouter } from "./resources/api-key/api-key.user.router.ts";
import { ClientRepository } from "./resources/client/client.repository.ts";
import { ClientService } from "./resources/client/client.service.ts";
import { clientUserRouter } from "./resources/client/client.user.router.ts";
import { InvoiceRepository } from "./resources/invoice/invoice.repository.ts";
import { InvoiceService } from "./resources/invoice/invoice.service.ts";
import { invoiceUserRouter } from "./resources/invoice/invoice.user.router.ts";
import { ProjectRepository } from "./resources/project/project.repository.ts";
import { ProjectService } from "./resources/project/project.service.ts";
import { projectUserRouter } from "./resources/project/project.user.router.ts";
import { OrganizationDirectoryRepository } from "./resources/superadmin/organization-directory.repository.ts";
import { superadminUserRouter } from "./resources/superadmin/superadmin.user.router.ts";
import { TimeEntryRepository } from "./resources/time-entry/time-entry.repository.ts";
import { TimeEntryService } from "./resources/time-entry/time-entry.service.ts";
import { timeEntryUserRouter } from "./resources/time-entry/time-entry.user.router.ts";
import type { AppContext, CreateContextInput } from "./trpc/context.ts";
import { buildTrpc } from "./trpc/init.ts";
import {
    buildSuperadminProcedures,
    type SuperadminRouterContext,
} from "./trpc/superadmin.procedures.ts";
import { buildUserProcedures, type UserRouterContext } from "./trpc/user.procedures.ts";

export interface AppDeps {
    db: Database;
    auth: Auth;
}

/** Composes the backend graph and returns routers, context, and caller factories. */
export function buildApp({ db, auth }: AppDeps) {
    const { t, router, baseProcedure } = buildTrpc();
    const { authProcedure, orgProcedure } = buildUserProcedures(baseProcedure);
    const { superadminProcedure } = buildSuperadminProcedures(baseProcedure);
    const transactions = new TransactionRunner(db);
    const organizationDirectoryRepository = new OrganizationDirectoryRepository(db);
    const clientRepository = new ClientRepository(db);
    const projectRepository = new ProjectRepository(db);
    const timeEntryRepository = new TimeEntryRepository(db);
    const invoiceRepository = new InvoiceRepository(db);
    const clientService = new ClientService(clientRepository);
    const projectService = new ProjectService(projectRepository, clientRepository);
    const timeEntryService = new TimeEntryService(timeEntryRepository, projectRepository);
    const invoiceService = new InvoiceService(invoiceRepository, clientRepository, transactions);

    const userContext: UserRouterContext = { router, authProcedure, orgProcedure };
    const superadminContext: SuperadminRouterContext = { router, superadminProcedure };
    const userRouter = router({
        me: authProcedure.query(({ ctx: { session } }) => ({
            id: session.user.id,
            name: session.user.name,
            email: session.user.email,
        })),
        organization: router({
            active: orgProcedure.query(({ ctx: { session } }) => ({
                id: session.organizationId,
            })),
        }),
        apiKeys: apiKeyUserRouter(userContext),
        clients: clientUserRouter({ ...userContext, clientService }),
        projects: projectUserRouter({ ...userContext, projectService }),
        timeEntries: timeEntryUserRouter({ ...userContext, timeEntryService }),
        invoices: invoiceUserRouter({ ...userContext, invoiceService }),
        superadmin: superadminUserRouter({
            ...superadminContext,
            organizationDirectoryRepository,
        }),
    });

    const createContext = ({ headers }: CreateContextInput): AppContext => ({ auth, headers });
    return {
        userRouter,
        createContext,
        createUserCaller: t.createCallerFactory(userRouter),
        services: { clients: clientService, invoices: invoiceService },
    };
}

export type App = ReturnType<typeof buildApp>;
export type UserAppRouter = App["userRouter"];
export type UserCaller = ReturnType<App["createUserCaller"]>;
