import http from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: any;
  token?: string;
}

interface MockJob {
  id: string;
  projectId: string;
  type: "entries" | "file";
  status: "queued" | "running" | "completed" | "failed";
  total: number;
  completed: number;
  failed: number;
  polls: number;
  work: { hash: string; source: string; locale: string; branch: string }[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

interface MockFile {
  id: string;
  projectId: string;
  fileName: string;
  fileFormat: string;
  content: string;
  locales: string[];
  jobId: string;
}

export interface MockOptions {
  /** How many GET /v1/jobs/:id polls before a job completes. */
  pollsToComplete?: number;
  /** Sources the fake engine refuses to translate. */
  failSources?: string[];
  translate?: (source: string, locale: string) => string;
}

/** An in-memory implementation of the Generic Translation HTTP API routes the CLI uses (per SPEC.md). */
export class MockGenericTranslation {
  server!: http.Server;
  url = "";
  requests: RecordedRequest[] = [];
  options: Required<MockOptions>;

  users = new Map<string, { id: string; email: string; password: string; name: string }>();
  sessions = new Map<string, string>(); // token -> userId
  orgs = new Map<string, { id: string; name: string; owner: string }>();
  projects = new Map<string, any>();
  keys = new Map<string, { id: string; projectId: string; name: string; permissions: string[]; key: string; createdAt: string }>();
  /** `${projectId}:${branch}:${locale}` -> hash -> text */
  translations = new Map<string, Record<string, string>>();
  jobs = new Map<string, MockJob>();
  files = new Map<string, MockFile>();
  published: { projectId: string; locales: string[] }[] = [];
  private seq = 0;

  constructor(options: MockOptions = {}) {
    this.options = {
      pollsToComplete: options.pollsToComplete ?? 2,
      failSources: options.failSources ?? [],
      translate: options.translate ?? ((source, locale) => `[${locale}] ${source}`),
    };
  }

  id(prefix: string): string {
    return `${prefix}_${(++this.seq).toString(36).padStart(6, "0")}`;
  }

  /** Create a user + org + project + API key without going through HTTP. */
  seed(opts: { locales?: string[]; defaultLocale?: string } = {}) {
    const userId = this.id("usr");
    this.users.set("dev@example.test", { id: userId, email: "dev@example.test", password: "hunter22", name: "Dev" });
    const orgId = this.id("org");
    this.orgs.set(orgId, { id: orgId, name: "Dev's org", owner: userId });
    const project = this.createProject(orgId, { name: "Demo", defaultLocale: opts.defaultLocale ?? "en", locales: opts.locales ?? ["es", "fr"] });
    const key = this.createKey(project.id, "seed");
    const session = `gt-sess-${this.id("s")}`;
    this.sessions.set(session, userId);
    return { userId, orgId, projectId: project.id as string, apiKey: key.key, session };
  }

  createProject(orgId: string, body: any) {
    const now = new Date().toISOString();
    const project = {
      id: this.id("prj"),
      orgId,
      name: body.name,
      defaultLocale: body.defaultLocale ?? "en",
      locales: body.locales ?? [],
      cdnEnabled: true,
      requiresReview: false,
      model: "mock",
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(project.id, project);
    return project;
  }

  createKey(projectId: string, name: string, permissions: string[] = ["project:read", "translations:enqueue", "translations:write", "files:read", "files:write"]) {
    const record = { id: this.id("key"), projectId, name, permissions, key: `gt-api-${this.id("k")}${"x".repeat(16)}`, createdAt: new Date().toISOString() };
    this.keys.set(record.id, record);
    return record;
  }

  map(projectId: string, branch: string, locale: string): Record<string, string> {
    const key = `${projectId}:${branch}:${locale}`;
    let map = this.translations.get(key);
    if (!map) this.translations.set(key, (map = {}));
    return map;
  }

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: any;
        try {
          body = text ? JSON.parse(text) : undefined;
        } catch {
          return this.send(res, 400, { error: "Body is not JSON", code: "invalid_request" });
        }
        try {
          this.route(req, res, body);
        } catch (err) {
          this.send(res, 500, { error: (err as Error).message, code: "internal" });
        }
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private send(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  }

  private advance(job: MockJob): void {
    if (job.status === "completed" || job.status === "failed") return;
    job.polls++;
    job.status = "running";
    if (job.polls < this.options.pollsToComplete) {
      job.completed = Math.floor((job.total * job.polls) / this.options.pollsToComplete);
      return;
    }
    job.completed = 0;
    job.failed = 0;
    for (const item of job.work) {
      if (this.options.failSources.includes(item.source)) {
        job.failed++;
        continue;
      }
      this.map(job.projectId, item.branch, item.locale)[item.hash] = this.options.translate(item.source, item.locale);
      job.completed++;
    }
    if (job.type === "file") job.completed = job.total;
    job.status = "completed";
    job.completedAt = new Date().toISOString();
    job.updatedAt = job.completedAt;
  }

  private publicJob(job: MockJob) {
    const { work: _work, polls: _polls, ...rest } = job;
    return rest;
  }

  private route(req: http.IncomingMessage, res: http.ServerResponse, body: any): void {
    const url = new URL(req.url ?? "/", "http://mock");
    const method = req.method ?? "GET";
    const path = url.pathname;
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    this.requests.push({ method, path, query: Object.fromEntries(url.searchParams), body, token });
    const send = (status: number, payload: unknown) => this.send(res, status, payload);
    const fail = (status: number, code: string, error: string) => send(status, { error, code });

    if (method === "GET" && path === "/") return send(200, { name: "generic-translation-api", version: "mock", docs: "" });

    // ---- auth (no token needed)
    if (method === "POST" && path === "/v1/auth/signup") {
      if (!body?.email || !body?.password) return fail(400, "invalid_request", "email and password are required");
      if (this.users.has(body.email)) return fail(409, "conflict", "An account with this email already exists");
      const user = { id: this.id("usr"), email: body.email, password: body.password, name: body.name ?? "" };
      this.users.set(user.email, user);
      const org = { id: this.id("org"), name: `${user.name || user.email}'s org`, owner: user.id };
      this.orgs.set(org.id, org);
      const session = `gt-sess-${this.id("s")}`;
      this.sessions.set(session, user.id);
      return send(200, { token: session, user: { id: user.id, email: user.email, name: user.name }, org });
    }
    if (method === "POST" && path === "/v1/auth/login") {
      const user = this.users.get(body?.email);
      if (!user || user.password !== body?.password) return fail(401, "unauthenticated", "Invalid email or password");
      const session = `gt-sess-${this.id("s")}`;
      this.sessions.set(session, user.id);
      return send(200, { token: session, user: { id: user.id, email: user.email, name: user.name } });
    }

    // ---- everything else is authenticated
    const sessionUser = token ? this.sessions.get(token) : undefined;
    const key = token ? [...this.keys.values()].find((k) => k.key === token) : undefined;
    if (!sessionUser && !key) return fail(401, "unauthenticated", "Missing or invalid credentials");

    if (method === "POST" && path === "/v1/auth/logout") {
      if (token) this.sessions.delete(token);
      return send(200, { ok: true });
    }
    if (method === "GET" && path === "/v1/me") {
      if (!sessionUser) return fail(403, "permission_missing", "API keys cannot access /v1/me");
      const user = [...this.users.values()].find((u) => u.id === sessionUser)!;
      const orgs = [...this.orgs.values()].filter((o) => o.owner === user.id).map((o) => ({ id: o.id, name: o.name, role: "owner" }));
      return send(200, { user: { id: user.id, email: user.email, name: user.name }, orgs });
    }

    let m: RegExpExecArray | null;
    if ((m = /^\/v1\/orgs\/([^/]+)\/projects$/.exec(path))) {
      if (!sessionUser) return fail(403, "permission_missing", "Needs a session");
      const orgId = m[1]!;
      if (!this.orgs.has(orgId)) return fail(404, "not_found", "Organization not found");
      if (method === "GET") return send(200, [...this.projects.values()].filter((p) => p.orgId === orgId));
      if (method === "POST") {
        if (!body?.name) return fail(400, "invalid_request", "name is required");
        return send(201, this.createProject(orgId, body));
      }
    }

    if ((m = /^\/v1\/jobs\/([^/]+)$/.exec(path)) && method === "GET") {
      const job = this.jobs.get(m[1]!);
      if (!job) return fail(404, "not_found", "Job not found");
      this.advance(job);
      return send(200, this.publicJob(job));
    }

    if ((m = /^\/v1\/projects\/([^/]+)(\/.*)?$/.exec(path))) {
      let projectId = decodeURIComponent(m[1]!);
      const rest = m[2] ?? "";
      if (projectId === "current") {
        if (!key) return fail(400, "invalid_request", "`current` only works with a project API key");
        projectId = key.projectId;
      }
      const project = this.projects.get(projectId);
      if (!project) return fail(404, "not_found", "Project not found");
      if (key && key.projectId !== projectId) return fail(403, "permission_missing", "This key belongs to another project");
      const needs = (permission: string) => !key || key.permissions.includes(permission);

      if (rest === "" && method === "GET") return send(200, project);
      if (rest === "/stats" && method === "GET") {
        return send(200, {
          strings: 0,
          files: [...this.files.values()].filter((f) => f.projectId === projectId).length,
          lastPublishedAt: null,
          locales: project.locales.map((locale: string) => ({ locale, translated: Object.keys(this.map(projectId, "main", locale)).length, approved: 0, total: 0, percent: 0 })),
        });
      }
      if (rest === "/jobs" && method === "GET") {
        return send(200, [...this.jobs.values()].filter((j) => j.projectId === projectId).map((j) => this.publicJob(j)));
      }
      if (rest === "/keys") {
        if (key) return fail(403, "permission_missing", "Managing keys needs a session");
        if (method === "GET") return send(200, [...this.keys.values()].filter((k) => k.projectId === projectId).map(({ key: _secret, ...record }) => record));
        if (method === "POST") return send(201, this.createKey(projectId, body?.name ?? "key", body?.permissions));
      }
      if ((m = /^\/keys\/([^/]+)$/.exec(rest)) && method === "DELETE") {
        if (!this.keys.delete(m[1]!)) return fail(404, "not_found", "Key not found");
        return send(200, { ok: true });
      }

      if (rest === "/entries" && method === "POST") {
        if (!needs("translations:enqueue")) return fail(403, "permission_missing", "Key lacks translations:enqueue");
        if (!Array.isArray(body?.entries)) return fail(400, "invalid_request", "entries must be an array");
        if (body.entries.length > 2000) return fail(400, "invalid_request", "At most 2000 entries per call");
        const locales: string[] = body.locales ?? project.locales;
        const branch: string = body.branch ?? "main";
        const now = new Date().toISOString();
        const job: MockJob = { id: this.id("job"), projectId, type: "entries", status: "queued", total: 0, completed: 0, failed: 0, polls: 0, work: [], createdAt: now, updatedAt: now };
        let cached = 0;
        for (const entry of body.entries) {
          if (typeof entry.source !== "string" || typeof entry.hash !== "string") return fail(400, "invalid_request", "Each entry needs source and hash");
          for (const locale of locales) {
            if (!body.force && this.map(projectId, branch, locale)[entry.hash] !== undefined) cached++;
            else job.work.push({ hash: entry.hash, source: entry.source, locale, branch });
          }
        }
        job.total = job.work.length;
        this.jobs.set(job.id, job);
        return send(200, { jobId: job.id, total: job.total, cached });
      }

      if ((m = /^\/translations\/([^/]+)$/.exec(rest)) && method === "GET") {
        return send(200, this.map(projectId, url.searchParams.get("branch") ?? "main", decodeURIComponent(m[1]!)));
      }

      if (rest === "/files" && method === "POST") {
        if (!needs("files:write")) return fail(403, "permission_missing", "Key lacks files:write");
        if (!body?.fileName || !body?.fileFormat || typeof body.content !== "string") return fail(400, "invalid_request", "fileName, fileFormat and content are required");
        const now = new Date().toISOString();
        const locales: string[] = body.locales ?? project.locales;
        const job: MockJob = { id: this.id("job"), projectId, type: "file", status: "queued", total: locales.length, completed: 0, failed: 0, polls: 0, work: [], createdAt: now, updatedAt: now };
        this.jobs.set(job.id, job);
        const file: MockFile = { id: this.id("fil"), projectId, fileName: body.fileName, fileFormat: body.fileFormat, content: body.content, locales, jobId: job.id };
        this.files.set(file.id, file);
        return send(200, { fileId: file.id, jobId: job.id });
      }
      if (rest === "/files" && method === "GET") {
        return send(
          200,
          [...this.files.values()].filter((f) => f.projectId === projectId).map((f) => ({ id: f.id, fileName: f.fileName, fileFormat: f.fileFormat, locales: f.locales.map((locale) => ({ locale, status: "ready" })) })),
        );
      }
      if ((m = /^\/files\/([^/]+)\/content$/.exec(rest)) && method === "GET") {
        const file = this.files.get(m[1]!);
        if (!file || file.projectId !== projectId) return fail(404, "not_found", "File not found");
        const locale = url.searchParams.get("locale");
        if (!locale) return send(200, { status: "ready", content: file.content, fileName: file.fileName });
        const job = this.jobs.get(file.jobId)!;
        if (job.status !== "completed") {
          this.advance(job);
          return send(200, { status: "pending", fileName: file.fileName });
        }
        return send(200, { status: "ready", content: this.translateFile(file, locale), fileName: file.fileName });
      }

      if (rest === "/publish" && method === "POST") {
        if (!needs("translations:write")) return fail(403, "permission_missing", "Key lacks translations:write");
        const locales: string[] = body?.locales ?? project.locales;
        this.published.push({ projectId, locales });
        return send(200, { published: locales, version: this.published.length });
      }
    }

    return fail(404, "not_found", `No route for ${method} ${path}`);
  }

  private translateFile(file: MockFile, locale: string): string {
    if (file.fileFormat === "json") {
      const walk = (value: unknown): unknown => {
        if (typeof value === "string") return this.options.translate(value, locale);
        if (Array.isArray(value)) return value.map(walk);
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
        return value;
      };
      return JSON.stringify(walk(JSON.parse(file.content)), null, 2) + "\n";
    }
    return file.content
      .split("\n")
      .map((line) => (line.trim() ? this.options.translate(line, locale) : line))
      .join("\n");
  }
}
