import mongoose from "mongoose";

export function makeAnalysis(
  quote = "Users must log in with email and password.",
  priority = "Must"
) {
  return {
    objectives: ["Let users sign in securely"],
    features: [{ name: "Login", priority, sourceQuote: quote }],
    technicalRequirements: ["Email and password authentication"],
    stackSuggestions: ["Express with JWT"],
    milestones: ["Week 1: authentication"],
    clarificationQuestions: ["Is single sign-on required?"],
  };
}

export function scripted(responses) {
  const queue = [...responses];
  const calls = [];
  const generate = async (system, user) => {
    calls.push(user);
    if (queue.length === 0) throw new Error("No more scripted responses");
    return queue.shift();
  };
  return { generate, calls };
}

function cloneValue(val) {
  if (val == null || typeof val !== "object") return val;
  if (val instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(val);
  if (val instanceof Date) return new Date(val.getTime());
  if (val instanceof RegExp) return new RegExp(val.source, val.flags);
  if (Buffer.isBuffer(val)) return Buffer.from(val);
  if (Array.isArray(val)) return val.map(cloneValue);
  const copy = {};
  for (const [k, v] of Object.entries(val)) {
    copy[k] = cloneValue(v);
  }
  return copy;
}

function getByPath(obj, path) {
  return String(path)
    .split(".")
    .reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

function setByPath(obj, path, value) {
  const parts = String(path).split(".");
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!curr[key] || typeof curr[key] !== "object") curr[key] = {};
    curr = curr[key];
  }
  curr[parts[parts.length - 1]] = value;
}

function valuesEqual(a, b) {
  if (a == null && b == null) return true;
  if (a instanceof mongoose.Types.ObjectId || b instanceof mongoose.Types.ObjectId) {
    return String(a) === String(b);
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function matchCondition(docVal, cond) {
  if (cond && typeof cond === "object" && !(cond instanceof mongoose.Types.ObjectId) && !(cond instanceof Date) && !(cond instanceof RegExp)) {
    if ("$in" in cond) {
      return cond.$in.some((item) =>
        Array.isArray(docVal) ? docVal.some((v) => valuesEqual(v, item)) : valuesEqual(docVal, item)
      );
    }
    if ("$ne" in cond) return !valuesEqual(docVal, cond.$ne);
    if ("$gt" in cond) return docVal > cond.$gt;
    if ("$gte" in cond) return docVal >= cond.$gte;
    if ("$lt" in cond) return docVal < cond.$lt;
    if ("$lte" in cond) return docVal <= cond.$lte;
    if ("$regex" in cond) {
      const rx = cond.$regex instanceof RegExp ? cond.$regex : new RegExp(cond.$regex, cond.$options || "");
      return rx.test(String(docVal ?? ""));
    }
  }
  if (cond instanceof RegExp) {
    return cond.test(String(docVal ?? ""));
  }
  if (Array.isArray(docVal) && !Array.isArray(cond)) {
    return docVal.some((item) => valuesEqual(item, cond));
  }
  return valuesEqual(docVal, cond);
}

function matchesQuery(doc, query = {}) {
  for (const [key, cond] of Object.entries(query)) {
    if (key === "$or") {
      if (!Array.isArray(cond) || !cond.some((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }
    if (key === "$and") {
      if (!Array.isArray(cond) || !cond.every((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }
    if (key === "$text") {
      const needle = String(cond?.$search || "").toLowerCase();
      const hay = `${doc.name || ""} ${doc.clientName || ""} ${(doc.tags || []).join(" ")}`.toLowerCase();
      if (!needle.split(/\s+/).every((term) => hay.includes(term))) return false;
      continue;
    }
    const docVal = getByPath(doc, key);
    if (!matchCondition(docVal, cond)) return false;
  }
  return true;
}

function applyUpdate(doc, update = {}) {
  if (update.$set) {
    for (const [key, value] of Object.entries(update.$set)) {
      setByPath(doc, key, value);
    }
  }
  if (update.$inc) {
    for (const [key, delta] of Object.entries(update.$inc)) {
      const curr = Number(getByPath(doc, key) || 0);
      setByPath(doc, key, curr + delta);
    }
  }
  if (update.$push) {
    for (const [key, val] of Object.entries(update.$push)) {
      const arr = getByPath(doc, key);
      if (Array.isArray(arr)) arr.push(val);
      else setByPath(doc, key, [val]);
    }
  }
  if (update.$addToSet) {
    for (const [key, val] of Object.entries(update.$addToSet)) {
      const arr = getByPath(doc, key) || [];
      if (!arr.some((item) => valuesEqual(item, val))) arr.push(val);
      setByPath(doc, key, arr);
    }
  }
  doc.updatedAt = new Date();
}

export function createMemoryModel(initialDocs = [], { immutable = false } = {}) {
  const docs = initialDocs.map((d) => ({
    _id: d._id || new mongoose.Types.ObjectId(),
    createdAt: d.createdAt || new Date(),
    updatedAt: d.updatedAt || new Date(),
    ...cloneValue(d),
  }));

  function wrapSingle(doc) {
    const cloned = doc ? cloneValue(doc) : null;
    const promise = Promise.resolve(cloned);
    return {
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
      select() {
        return this;
      },
      sort() {
        return this;
      },
      lean: async () => (doc ? cloneValue(doc) : null),
    };
  }

  function makeCursor(items) {
    let list = items.map((d) => cloneValue(d));
    let fields = null;
    let maxLimit = null;

    function project(item) {
      if (!fields) return item;
      const out = { _id: item._id };
      for (const f of fields) {
        if (f in item) out[f] = item[f];
      }
      return out;
    }

    const execute = async () => {
      let res = list;
      if (maxLimit != null) res = res.slice(0, maxLimit);
      return res.map(project);
    };

    return {
      sort(spec = {}) {
        const entries = Object.entries(spec);
        list.sort((a, b) => {
          for (const [field, dir] of entries) {
            if (a[field] > b[field]) return dir;
            if (a[field] < b[field]) return -dir;
          }
          return 0;
        });
        return this;
      },
      limit(n) {
        maxLimit = n;
        return this;
      },
      select(spec) {
        if (typeof spec === "string") {
          fields = spec.split(/\s+/).filter(Boolean);
        }
        return this;
      },
      lean: execute,
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      },
    };
  }

  return {
    docs,
    find(query = {}) {
      return makeCursor(docs.filter((d) => matchesQuery(d, query)));
    },
    findOne(query = {}) {
      const found = docs.find((d) => matchesQuery(d, query)) || null;
      return wrapSingle(found);
    },
    findById(id) {
      const found = docs.find((d) => valuesEqual(d._id, id)) || null;
      return wrapSingle(found);
    },
    async countDocuments(query = {}) {
      return docs.filter((d) => matchesQuery(d, query)).length;
    },
    async create(data) {
      const now = new Date();
      const created = {
        _id: new mongoose.Types.ObjectId(),
        createdAt: now,
        updatedAt: now,
        ...cloneValue(data),
      };
      docs.push(created);
      return {
        ...cloneValue(created),
        toObject: () => cloneValue(created),
      };
    },
    async updateOne(query, update) {
      if (immutable) throw new Error("Approval records are immutable and cannot be modified.");
      const found = docs.find((d) => matchesQuery(d, query));
      if (!found) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(found, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(query, update) {
      if (immutable) throw new Error("Approval records are immutable and cannot be modified.");
      let count = 0;
      for (const doc of docs) {
        if (matchesQuery(doc, query)) {
          applyUpdate(doc, update);
          count += 1;
        }
      }
      return { matchedCount: count, modifiedCount: count };
    },
    async findOneAndUpdate(query, update, options = {}) {
      if (immutable) throw new Error("Approval records are immutable and cannot be modified.");
      const found = docs.find((d) => matchesQuery(d, query));
      if (!found) return null;
      const before = cloneValue(found);
      applyUpdate(found, update);
      return options.new ? cloneValue(found) : before;
    },
    async findOneAndDelete(query) {
      const idx = docs.findIndex((d) => matchesQuery(d, query));
      if (idx === -1) return null;
      const [removed] = docs.splice(idx, 1);
      return cloneValue(removed);
    },
    async findByIdAndDelete(id) {
      const idx = docs.findIndex((d) => valuesEqual(d._id, id));
      if (idx === -1) return null;
      const [removed] = docs.splice(idx, 1);
      return cloneValue(removed);
    },
    async deleteMany(query = {}) {
      let deletedCount = 0;
      for (let i = docs.length - 1; i >= 0; i--) {
        if (matchesQuery(docs[i], query)) {
          docs.splice(i, 1);
          deletedCount += 1;
        }
      }
      return { deletedCount };
    },
  };
}

export function createMemoryModels() {
  return {
    Workspace: createMemoryModel(),
    User: createMemoryModel(),
    RefreshToken: createMemoryModel(),
    Project: createMemoryModel(),
    ProjectVersion: createMemoryModel(),
    ProjectBacklog: createMemoryModel(),
    RateCard: createMemoryModel(),
    ProjectPricing: createMemoryModel(),
    ProjectDocument: createMemoryModel(),
    ProjectDesign: createMemoryModel(),
    ProjectQuality: createMemoryModel(),
    QualityFindingDecision: createMemoryModel(),
    AssistantThread: createMemoryModel(),
    ApprovalRecord: createMemoryModel([], { immutable: true }),
    ChangeRequest: createMemoryModel(),
    Notification: createMemoryModel(),
    ApiKey: createMemoryModel(),
    WebhookEndpoint: createMemoryModel(),
    WebhookDelivery: createMemoryModel(),
    AnalysisTemplate: createMemoryModel(),
    Asset: createMemoryModel(),
    AuditLog: createMemoryModel(),
    ShareLink: createMemoryModel(),
    Analysis: createMemoryModel(),
  };
}

export function extractCookies(response) {
  const rawList =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
  const jar = {};
  for (const header of rawList) {
    const [pair] = header.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) {
      jar[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return { jar, raw: rawList };
}

export function formatCookieHeader(jar) {
  return Object.entries(jar)
    .filter(([, val]) => val !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}
