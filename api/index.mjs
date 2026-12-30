// server/app.ts
import "dotenv/config";
import crypto3 from "node:crypto";
import express from "express";
import { getAuth as getFirebaseAdminAuth } from "firebase-admin/auth";

// server/db.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cert, getApp, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
function stripOuterQuotes(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}
function normalizePrivateKey(raw) {
  return stripOuterQuotes(raw).replace(/\\n/g, "\n").replace(/\r\n/g, "\n").trim();
}
function loadFileFirebaseConfig() {
  const candidates = [path.resolve(process.cwd(), "firebase-applet-config.json")];
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(moduleDir, "../firebase-applet-config.json"));
  } catch {
  }
  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        return JSON.parse(fs.readFileSync(configPath, "utf8"));
      }
    } catch {
    }
  }
  return {};
}
function parseServiceAccountJson(rawJsonEnv) {
  const unwrapped = stripOuterQuotes(rawJsonEnv);
  let candidate = unwrapped.startsWith("{") ? unwrapped : Buffer.from(unwrapped, "base64").toString("utf8").trim();
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const repaired = candidate.replace(/\r?\n/g, "\\n");
    try {
      parsed = JSON.parse(repaired);
    } catch {
      throw new Error(
        "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON or base64-encoded JSON. Copy the entire downloaded Firebase service account JSON file (from { to }) without extra quotes."
      );
    }
  }
  const projectId = typeof parsed.project_id === "string" ? parsed.project_id : typeof parsed.projectId === "string" ? parsed.projectId : "";
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email : typeof parsed.clientEmail === "string" ? parsed.clientEmail : "";
  const rawPrivateKey = typeof parsed.private_key === "string" ? parsed.private_key : typeof parsed.privateKey === "string" ? parsed.privateKey : "";
  if (!projectId || !clientEmail || !rawPrivateKey) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT_JSON is missing required fields (project_id, client_email, or private_key)."
    );
  }
  return {
    projectId: projectId.trim(),
    clientEmail: clientEmail.trim(),
    privateKey: normalizePrivateKey(rawPrivateKey)
  };
}
function initializeFirebaseAdmin() {
  try {
    const fileConfig = loadFileFirebaseConfig();
    let serviceAccount = null;
    let mode = "adc-fallback";
    const rawJsonEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
    const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
    if (rawJsonEnv) {
      serviceAccount = parseServiceAccountJson(rawJsonEnv);
      mode = "service-account-json";
    } else if (clientEmail && rawPrivateKey) {
      const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || fileConfig.projectId || "";
      if (!projectId) {
        throw new Error(
          "FIREBASE_PROJECT_ID is required when using FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY."
        );
      }
      serviceAccount = {
        projectId: stripOuterQuotes(projectId),
        clientEmail: stripOuterQuotes(clientEmail),
        privateKey: normalizePrivateKey(rawPrivateKey)
      };
      mode = "env-fields";
    }
    const resolvedProjectId = process.env.FIREBASE_PROJECT_ID?.trim() || serviceAccount?.projectId || fileConfig.projectId || "";
    const resolvedDatabaseId = process.env.FIRESTORE_DATABASE_ID?.trim() || fileConfig.firestoreDatabaseId || "(default)";
    if (!resolvedProjectId) {
      throw new Error(
        "Missing Firebase project ID. Include firebase-applet-config.json or set FIREBASE_PROJECT_ID."
      );
    }
    const app2 = getApps().length ? getApp() : initializeApp(
      serviceAccount ? {
        credential: cert(serviceAccount),
        projectId: resolvedProjectId
      } : {
        projectId: resolvedProjectId
      }
    );
    const db = resolvedDatabaseId && resolvedDatabaseId !== "(default)" ? getFirestore(app2, resolvedDatabaseId) : getFirestore(app2);
    return { app: app2, db, mode, error: null };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = rawMsg.includes("FIREBASE_") || rawMsg.includes("Missing Firebase") ? rawMsg : `Firebase Admin initialization failed: ${rawMsg}`;
    console.error("[firebase-admin init error]", safeMsg);
    return { app: null, db: null, mode: "error", error: safeMsg };
  }
}
var initResult = initializeFirebaseAdmin();
var firebaseCredentialMode = initResult.mode;
var firebaseInitError = initResult.error;
var firebaseReady = Boolean(initResult.app && initResult.db && !initResult.error);
var adminApp = initResult.app;
var firestore = initResult.db;
var COLLECTIONS = {
  adminAuth: "admin_auth",
  serverConfig: "server_config",
  admins: "admins",
  students: "students",
  sessions: "sessions",
  courses: "courses",
  modules: "modules",
  studentModuleUnlocks: "student_module_unlocks",
  moduleCompletions: "module_completions",
  quizzes: "quizzes",
  quizAttempts: "quiz_attempts",
  certificates: "certificates",
  forumPosts: "forum_posts",
  forumReplies: "forum_replies"
};
var cachedVaultKey = null;
async function getCredentialVaultKey() {
  if (cachedVaultKey) return cachedVaultKey;
  const envSecret = process.env.CREDENTIAL_VAULT_SECRET?.trim();
  if (envSecret) {
    cachedVaultKey = crypto.createHash("sha256").update(envSecret).digest();
    return cachedVaultKey;
  }
  const docRef = firestore.collection(COLLECTIONS.serverConfig).doc("credential_vault_key");
  const snap = await docRef.get();
  const existing = snap.exists ? snap.data()?.value : void 0;
  if (existing && /^[0-9a-f]{64}$/i.test(existing)) {
    cachedVaultKey = Buffer.from(existing, "hex");
    return cachedVaultKey;
  }
  const generated = crypto.randomBytes(32).toString("hex");
  await docRef.set({ value: generated });
  cachedVaultKey = Buffer.from(generated, "hex");
  return cachedVaultKey;
}
function isFirestorePermissionError(err) {
  if (!err || typeof err !== "object") return false;
  const code = err.code;
  const msg = String(err.message || "");
  return code === 7 || msg.includes("PERMISSION_DENIED") || msg.includes("Missing or insufficient permissions");
}
function isFirestoreCredentialError(err) {
  if (!err || typeof err !== "object") return false;
  const msg = String(err.message || "");
  return msg.includes("Could not load the default credentials") || msg.includes("Unable to detect a Project Id") || msg.includes("DECODER routines") || msg.includes("PEM routines") || msg.includes("invalid_grant") || msg.includes("Failed to parse private key") || msg.includes("FIREBASE_SERVICE_ACCOUNT_JSON") || msg.includes("FIREBASE_PROJECT_ID");
}

// server/seed.ts
var seedComplete = false;
var seedInFlight = null;
async function seedInitialCurriculum() {
  if (seedComplete) return;
  if (seedInFlight) return seedInFlight;
  seedInFlight = (async () => {
    const existingSnap = await firestore.collection(COLLECTIONS.courses).limit(1).get();
    if (!existingSnap.empty) {
      seedComplete = true;
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const course1Cert = {
      title: "Certificate of Clinical Mastery",
      subtitle: "Evidence-Based Medical Nutrition Therapy",
      signatoryName: "Dr. Nadia Al-Mansoor, PhD, RD",
      signatoryTitle: "Clinical Curriculum Director \xB7 NuEra Academy",
      accreditationCode: "CDR-CEU-2026-MNT40",
      accentColor: "#007B8A",
      sealText: "NUERA BOARD CERTIFIED",
      templateStyle: "clinical-classic"
    };
    const course2Cert = {
      title: "Specialist Credential in Metabolic Nutrition",
      subtitle: "Sports Bioenergetics & Micronutrient Periodization",
      signatoryName: "Dr. Nadia Al-Mansoor, PhD, RD",
      signatoryTitle: "Clinical Curriculum Director \xB7 NuEra Academy",
      accreditationCode: "ISSN-CEU-2026-SMN18",
      accentColor: "#1B0684",
      sealText: "METABOLIC SPECIALIST",
      templateStyle: "modern-ribbon"
    };
    const batch = firestore.batch();
    batch.set(firestore.collection(COLLECTIONS.courses).doc("course_mnt_cardiometabolic"), {
      title: "Cardiometabolic Medical Nutrition Therapy",
      track: "Clinical & Medical Nutrition",
      description: "Comprehensive clinical protocols for insulin resistance, dyslipidemia, hypertension, and renal-protective dietary interventions grounded in randomized controlled trials.",
      ceCredits: 12.5,
      coverImage: "/src/assets/images/course_medical_nutrition_1796445110340.jpg",
      certificateConfig: course1Cert,
      isPublished: true,
      createdAt: now
    });
    batch.set(firestore.collection(COLLECTIONS.courses).doc("course_sports_bioenergetics"), {
      title: "Sports Bioenergetics & Precision Hydration",
      track: "Sports & Metabolic Performance",
      description: "Quantitative energy availability modeling, carbohydrate periodization, electrolyte sweat-rate calculations, and recovery nutrition for endurance and strength athletes.",
      ceCredits: 8,
      coverImage: "/src/assets/images/course_sports_metabolic_1796445110558.jpg",
      certificateConfig: course2Cert,
      isPublished: true,
      createdAt: now
    });
    const modulesSeed = [
      {
        id: "mod_mnt_1",
        courseId: "course_mnt_cardiometabolic",
        orderIndex: 1,
        title: "Glycemic Variability & Continuous Glucose Biomarkers",
        summary: "Interpreting ambulatory glucose profiles (AGP), postprandial excursions, and fiber-first meal sequencing in Type 2 diabetes and prediabetes.",
        evidenceNotes: "Primary Evidence: ADA Standards of Care in Diabetes (2026), Section 5; Shukla et al., BMJ Open Diabetes Research & Care (meal-order glycemic blunting RCT, n=16, 28.6% iAUC reduction).",
        durationMinutes: 34
      },
      {
        id: "mod_mnt_2",
        courseId: "course_mnt_cardiometabolic",
        orderIndex: 2,
        title: "Atherogenic Lipoproteins, ApoB & Portfolio Dietary Patterns",
        summary: "Targeting non-HDL-C and ApoB reduction via viscous soluble fiber, phytosterols, and monounsaturated fatty acid substitution.",
        evidenceNotes: "Primary Evidence: PREDIMED-Plus 6-year cardiovascular outcomes; Jenkins et al., JAMA Portfolio Diet RCT (28.6% LDL-C reduction comparable to first-generation statin monotherapy).",
        durationMinutes: 42
      },
      {
        id: "mod_mnt_3",
        courseId: "course_mnt_cardiometabolic",
        orderIndex: 3,
        title: "Renal-Protective Protein Prescription in CKD Stages 3\u20134",
        summary: "Balancing adequate nitrogen balance with glomerular hyperfiltration protection, plant-dominant low-protein diets (PLADO), and potassium-phosphorus bioaccessibility.",
        evidenceNotes: "Primary Evidence: KDOQI Clinical Practice Guideline for Nutrition in CKD (2024 Update); Kalantar-Zadeh et al., PLADO framework on inorganic vs. organic phosphorus bioavailability.",
        durationMinutes: 38
      },
      {
        id: "mod_sports_1",
        courseId: "course_sports_bioenergetics",
        orderIndex: 1,
        title: "RED-S Diagnosis & Low Energy Availability Thresholds",
        summary: "Calculating Energy Availability (EA = [EI - EEE] / FFM) and screening endocrine, bone mineral density, and hematological biomarkers in clinical sports practice.",
        evidenceNotes: "Primary Evidence: IOC Consensus Statement on Relative Energy Deficiency in Sport (REDs, Br J Sports Med); Mountjoy et al., <30 kcal/kg FFM/day threshold dynamics.",
        durationMinutes: 30
      },
      {
        id: "mod_sports_2",
        courseId: "course_sports_bioenergetics",
        orderIndex: 2,
        title: "Dual-Transporter Carbohydrate Oxidation & Sweat Sodium",
        summary: "Optimizing SGLT1 + GLUT5 exogenous carbohydrate ratios (1:0.8 maltodextrin-to-fructose) up to 90\u2013120 g/hr alongside individualized sodium replacement.",
        evidenceNotes: "Primary Evidence: Jeukendrup AE, Sports Medicine; Rowlands et al., 1:0.8 glucose-fructose co-ingestion oxidation efficiency and GI tolerance trials.",
        durationMinutes: 36
      }
    ];
    for (const mod of modulesSeed) {
      batch.set(firestore.collection(COLLECTIONS.modules).doc(mod.id), {
        courseId: mod.courseId,
        orderIndex: mod.orderIndex,
        title: mod.title,
        summary: mod.summary,
        evidenceNotes: mod.evidenceNotes,
        driveVideoId: "",
        driveVideoName: "",
        driveMaterialId: "",
        driveMaterialName: "",
        driveMaterialMime: "",
        durationMinutes: mod.durationMinutes
      });
    }
    const quizzesSeed = [
      {
        id: "quiz_mnt_1",
        courseId: "course_mnt_cardiometabolic",
        moduleId: "mod_mnt_1",
        isFinalExam: false,
        title: "Module 1 Checkpoint: Glycemic Biomarkers",
        passingScore: 80,
        questions: [
          {
            id: "q1",
            prompt: "Which meal-sequencing order produces the lowest postprandial glucose iAUC in adults with Type 2 diabetes?",
            options: [
              "Refined carbohydrate first, followed by vegetables and protein 15 minutes later",
              "Non-starchy vegetables and lean protein consumed prior to carbohydrate intake",
              "Simple fruit juice appetizer prior to mixed lipid-protein intake",
              "Liquid carbohydrate supplement blended with protein"
            ],
            correctIndex: 1,
            rationale: "Consuming non-starchy fiber and protein first delays gastric emptying and stimulates GLP-1 secretion, blunting postprandial glucose excursions by up to 28\u201337%."
          },
          {
            id: "q2",
            prompt: "What Time in Range (TIR, 70\u2013180 mg/dL) target is recommended for most non-pregnant adults with Type 2 diabetes on CGM?",
            options: ["> 50% of readings", "> 70% of readings", "> 95% of readings", "> 40% of readings"],
            correctIndex: 1,
            rationale: "International consensus guidelines specify >70% Time in Range (70\u2013180 mg/dL) with <4% below 70 mg/dL."
          }
        ]
      },
      {
        id: "quiz_mnt_final",
        courseId: "course_mnt_cardiometabolic",
        moduleId: null,
        isFinalExam: true,
        title: "Final Board Certification Exam: Cardiometabolic MNT",
        passingScore: 80,
        questions: [
          {
            id: "fq1",
            prompt: "Which dietary portfolio combination has demonstrated ~28% LDL-C reduction in controlled clinical trials?",
            options: [
              "Viscous soluble fiber, plant sterols, soy/legume protein, and tree nuts",
              "Ketogenic butter coffee paired with zero-fiber carnivore intake",
              "High-dose niacin monotherapy without dietary lipid modification",
              "Eliminating all dietary cholesterol while maintaining 18% kcal saturated fat"
            ],
            correctIndex: 0,
            rationale: "The Portfolio Diet combines four cholesterol-lowering food components that act additively across bile acid binding, micellar competition, and hepatic LDL receptor upregulation."
          },
          {
            id: "fq2",
            prompt: "Why does inorganic phosphate in processed foods pose a greater hyperphosphatemia risk in CKD than plant-derived phytate phosphorus?",
            options: [
              "Inorganic phosphate salts have ~90\u2013100% intestinal absorption versus ~20\u201340% for phytate-bound plant phosphorus",
              "Plant phosphorus is excreted exclusively via biliary pathways",
              "Inorganic phosphate increases calcitriol synthesis in Stage 4 CKD",
              "Phytate phosphorus binds directly to serum albumin"
            ],
            correctIndex: 0,
            rationale: "Humans lack endogenous phytase, limiting plant phosphorus bioavailability to roughly 20\u201340%, whereas inorganic phosphate additives are nearly 100% absorbed."
          },
          {
            id: "fq3",
            prompt: "Which apolipoprotein directly reflects the total number of circulating atherogenic lipoprotein particles (LDL, VLDL, IDL, Lp(a))?",
            options: ["ApoA-I", "ApoB-100", "ApoE2", "Chylomicron ApoB-48 only"],
            correctIndex: 1,
            rationale: "Every atherogenic particle carries exactly one molecule of ApoB, making plasma ApoB concentration the most accurate particle-count marker."
          }
        ]
      },
      {
        id: "quiz_sports_1",
        courseId: "course_sports_bioenergetics",
        moduleId: "mod_sports_1",
        isFinalExam: false,
        title: "Module 1 Checkpoint: Energy Availability",
        passingScore: 80,
        questions: [
          {
            id: "sq1",
            prompt: "How is Energy Availability (EA) formally calculated in clinical sports nutrition?",
            options: [
              "(Energy Intake - Exercise Energy Expenditure) / Fat-Free Mass (kg)",
              "(Energy Intake - Basal Metabolic Rate) / Total Body Weight (kg)",
              "Total Daily Energy Expenditure / Lean Body Mass (%)",
              "(Carbohydrate Intake \xD7 4) / Fat Mass (kg)"
            ],
            correctIndex: 0,
            rationale: "EA expresses the dietary energy remaining after exercise cost per kilogram of metabolically active Fat-Free Mass."
          },
          {
            id: "sq2",
            prompt: "For endurance efforts exceeding 2.5 hours, which glucose-to-fructose transporter ratio maximizes exogenous carbohydrate oxidation while minimizing GI distress?",
            options: [
              "1:0.8 glucose/maltodextrin to fructose",
              "1:3 glucose to galactose",
              "100% fructose solution",
              "1:2 sucrose to lactose"
            ],
            correctIndex: 0,
            rationale: "Combining SGLT1 (glucose) and GLUT5 (fructose) at a 1:0.8 ratio bypasses intestinal transporter saturation and enables 90+ g/hr oxidation."
          }
        ]
      },
      {
        id: "quiz_sports_final",
        courseId: "course_sports_bioenergetics",
        moduleId: null,
        isFinalExam: true,
        title: "Final Exam: Sports Bioenergetics & Precision Hydration",
        passingScore: 80,
        questions: [
          {
            id: "sfq1",
            prompt: "An athlete consumes 2,400 kcal, expends 900 kcal during training, and has 50 kg of Fat-Free Mass. What is their Energy Availability?",
            options: ["30 kcal/kg FFM/day", "48 kcal/kg FFM/day", "18 kcal/kg FFM/day", "38 kcal/kg FFM/day"],
            correctIndex: 0,
            rationale: "(2,400 - 900) / 50 = 1,500 / 50 = 30 kcal/kg FFM/day\u2014right at the clinical threshold requiring close RED-S monitoring."
          },
          {
            id: "sfq2",
            prompt: "Which electrolyte exhibits the widest inter-individual variation in human sweat (200 to 2,000+ mg/L)?",
            options: ["Potassium", "Sodium", "Magnesium", "Calcium"],
            correctIndex: 1,
            rationale: "Sweat sodium concentration varies nearly 10-fold between athletes due to CFTR channel reabsorption differences, requiring individualized sweat testing."
          }
        ]
      }
    ];
    for (const q of quizzesSeed) {
      batch.set(firestore.collection(COLLECTIONS.quizzes).doc(q.id), {
        courseId: q.courseId,
        moduleId: q.moduleId,
        isFinalExam: q.isFinalExam,
        title: q.title,
        passingScore: q.passingScore,
        questions: q.questions
      });
    }
    batch.set(firestore.collection(COLLECTIONS.forumPosts).doc("post_welcome_1"), {
      authorId: "admin_1",
      authorName: "Dr. Nadia Al-Mansoor",
      authorRole: "admin",
      authorCredential: "PhD, RD \xB7 Clinical Faculty",
      category: "Evidence & Research",
      title: "Welcome to the NuEra Clinical Peer Forum: Case Study Guidelines",
      body: "Use this peer forum to discuss de-identified patient nutrition interventions, critique newly published randomized trials, and coordinate study groups ahead of your board certification exams. Always omit patient-identifying details when sharing clinical labs.",
      isPinned: true,
      createdAt: now
    });
    batch.set(firestore.collection(COLLECTIONS.forumPosts).doc("post_case_2"), {
      authorId: "admin_1",
      authorName: "Dr. Nadia Al-Mansoor",
      authorRole: "admin",
      authorCredential: "PhD, RD \xB7 Clinical Faculty",
      category: "Clinical Case Study",
      title: "Case Discussion: Managing Elevated ApoB (128 mg/dL) with Statin Intolerance",
      body: "A 54-year-old male presents with ApoB 128 mg/dL, HbA1c 5.9%, and mild myalgia on low-dose rosuvastatin. How are you layering soluble psyllium, plant sterol esters, and EPA-rich marine lipids alongside Portfolio Diet swaps in outpatient practice?",
      isPinned: false,
      createdAt: now
    });
    await batch.commit();
    seedComplete = true;
  })().finally(() => {
    seedInFlight = null;
  });
  return seedInFlight;
}

// server/security.ts
import crypto2 from "node:crypto";
function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = crypto2.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto2.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto2.timingSafeEqual(derived, expected);
}
function generateSecureStudentPassword() {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*?";
  const all = upper + lower + digits + symbols;
  const chars = [
    upper[crypto2.randomInt(upper.length)],
    lower[crypto2.randomInt(lower.length)],
    digits[crypto2.randomInt(digits.length)],
    symbols[crypto2.randomInt(symbols.length)]
  ];
  for (let i = 0; i < 10; i++) {
    chars.push(all[crypto2.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto2.randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}
function generateSessionToken() {
  const rawToken = crypto2.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}
function hashToken(rawToken) {
  return crypto2.createHash("sha256").update(rawToken).digest("hex");
}
function normalizePhone(phone) {
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  return hasPlus ? `+${digits}` : digits;
}
function isValidPhone(phone) {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}
function isValidEmail(email) {
  const trimmed = email.trim();
  return trimmed.length >= 5 && trimmed.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}
function extractDriveFileId(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";
  if (isValidDriveFileId(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === "drive.google.com" || host === "docs.google.com") {
      const idParam = parsed.searchParams.get("id");
      if (idParam && isValidDriveFileId(idParam.trim())) {
        return idParam.trim();
      }
      const pathMatch = parsed.pathname.match(/\/(?:file\/d|d|open|document\/d|presentation\/d|spreadsheets\/d)\/([a-zA-Z0-9_-]{10,120})/);
      if (pathMatch && isValidDriveFileId(pathMatch[1])) {
        return pathMatch[1];
      }
    }
  } catch {
  }
  return "";
}
function isValidDriveFileId(fileId) {
  return /^[a-zA-Z0-9_-]{10,120}$/.test(fileId);
}
function generateCertificateCode() {
  const chunkA = crypto2.randomBytes(3).toString("hex").toUpperCase();
  const chunkB = crypto2.randomBytes(3).toString("hex").toUpperCase();
  return `NUERA-${chunkA}-${chunkB}`;
}
function encryptCredential(plainText, key) {
  const iv = crypto2.randomBytes(12);
  const cipher = crypto2.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}
function decryptCredential(payload, key) {
  if (!payload || typeof payload !== "string") return null;
  const parts = payload.split(":");
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(tagHex, "hex");
    const encrypted = Buffer.from(dataHex, "hex");
    if (iv.length !== 12 || authTag.length !== 16 || encrypted.length === 0) return null;
    const decipher = crypto2.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

// server/app.ts
var app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "2mb" }));
var ACADEMY_OWNER_EMAIL = (process.env.ADMIN_EMAIL?.trim() || "nutritiongate0@gmail.com").toLowerCase();
var activeAdminDriveAccessToken = null;
var activeAdminDriveConnectedBy = null;
var activeAdminDriveUpdatedAt = 0;
var authRateMap = /* @__PURE__ */ new Map();
function checkRateLimit(key, maxRequests = 20, windowMs = 15 * 60 * 1e3) {
  const now = Date.now();
  const entry = authRateMap.get(key);
  if (!entry || now > entry.resetAt) {
    authRateMap.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}
var asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});
var SESSION_COOKIE_NAME = "nuera_session";
var SHORT_SESSION_TTL_MS = 12 * 60 * 60 * 1e3;
var STAY_LOGGED_IN_TTL_MS = 30 * 24 * 60 * 60 * 1e3;
function parseCookieHeader(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }
  return cookies;
}
function isSecureRequest(req) {
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto === "https") return true;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(":")[0].toLowerCase();
  return host !== "localhost" && host !== "127.0.0.1";
}
function setSessionCookie(req, res, rawToken, maxAgeMs) {
  const maxAgeSeconds = Math.max(0, Math.floor(maxAgeMs / 1e3));
  const secure = isSecureRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSeconds}`,
    ...secure ? ["Secure", "SameSite=None", "Partitioned"] : ["SameSite=Lax"]
  ];
  res.append("Set-Cookie", attrs.join("; "));
}
function clearSessionCookie(req, res) {
  const secure = isSecureRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0",
    ...secure ? ["Secure", "SameSite=None", "Partitioned"] : ["SameSite=Lax"]
  ];
  res.append("Set-Cookie", attrs.join("; "));
}
function getBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}
function getCookieToken(req) {
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  return token && token.length >= 16 ? token : null;
}
function getSessionToken(req) {
  const bearer = getBearerToken(req);
  if (bearer) return { token: bearer, source: "bearer" };
  const cookie = getCookieToken(req);
  if (cookie) return { token: cookie, source: "cookie" };
  return null;
}
function isOriginAllowedForCookie(req) {
  const originHeader = req.get("origin");
  const expectedHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (expectedHost && originHost === expectedHost) return true;
      return false;
    } catch {
      return false;
    }
  }
  return req.get("x-requested-with") === "NuEra";
}
function resolveSessionTtlMs(stayLoggedIn) {
  if (stayLoggedIn === true) {
    return { ttlMs: STAY_LOGGED_IN_TTL_MS, persistent: true };
  }
  return { ttlMs: SHORT_SESSION_TTL_MS, persistent: false };
}
async function bumpCurriculumVersion() {
  const version = Date.now();
  await firestore.collection(COLLECTIONS.serverConfig).doc("curriculum_meta").set({ curriculumVersion: version }, { merge: true });
  return version;
}
async function loadSession(rawToken) {
  const tHash = hashToken(rawToken);
  const now = Date.now();
  const sessRef = firestore.collection(COLLECTIONS.sessions).doc(tHash);
  const sessSnap = await sessRef.get();
  if (!sessSnap.exists) return null;
  const sess = sessSnap.data();
  if (!sess || sess.expiresAt < now) {
    await sessRef.delete().catch(() => {
    });
    return null;
  }
  if (sess.role === "admin") {
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc("admin_1").get();
    const admin = adminSnap.exists ? adminSnap.data() : void 0;
    return {
      tokenHash: tHash,
      userId: sess.userId,
      role: "admin",
      fullName: admin?.fullName || "Platform Administrator",
      username: admin?.email || sess.email || ACADEMY_OWNER_EMAIL,
      credentialTier: "Academy Director & Admin"
    };
  }
  const studentSnap = await firestore.collection(COLLECTIONS.students).doc(sess.userId).get();
  if (!studentSnap.exists) return null;
  const student = studentSnap.data();
  if (student.status !== "active") return null;
  return {
    tokenHash: tHash,
    userId: studentSnap.id,
    role: "student",
    fullName: student.fullName,
    username: student.phone,
    credentialTier: student.credentialTier
  };
}
function requireAuth(req, res, next) {
  const auth = getSessionToken(req);
  if (!auth) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  if (auth.source === "cookie" && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase()) && !isOriginAllowedForCookie(req)) {
    res.status(403).json({ error: "Cross-origin request blocked." });
    return;
  }
  loadSession(auth.token).then((ctx) => {
    if (!ctx) {
      if (auth.source === "cookie") clearSessionCookie(req, res);
      res.status(401).json({ error: "Session expired. Please sign in again." });
      return;
    }
    req.sessionCtx = ctx;
    next();
  }).catch(next);
}
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.sessionCtx?.role !== "admin") {
      res.status(403).json({ error: "Administrator privileges required." });
      return;
    }
    next();
  });
}
async function deleteCollectionMatches(collectionName, field, value) {
  const snap = await firestore.collection(collectionName).where(field, "==", value).get();
  if (snap.empty) return;
  const batch = firestore.batch();
  for (const docSnap of snap.docs) {
    batch.delete(docSnap.ref);
  }
  await batch.commit();
}
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    firebaseReady,
    credentialMode: firebaseCredentialMode,
    ...firebaseInitError ? { error: firebaseInitError } : {}
  });
});
app.use("/api", (req, res, next) => {
  if (req.path === "/health") {
    next();
    return;
  }
  if (!firebaseReady || firebaseInitError) {
    res.status(503).json({
      error: firebaseInitError || "Firebase Admin is not configured on this server. Set FIREBASE_SERVICE_ACCOUNT_JSON in Vercel Environment Variables and redeploy."
    });
    return;
  }
  next();
});
function getConfiguredAdminPasscode() {
  const val = process.env.ADMIN_PASSCODE?.trim();
  if (!val || val === "MY_ADMIN_PASSCODE") return null;
  return val;
}
app.get(
  "/api/auth/bootstrap-status",
  asyncHandler(async (_req, res) => {
    await seedInitialCurriculum().catch(() => {
    });
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc("admin_1").get();
    const envPasscodeActive = Boolean(getConfiguredAdminPasscode());
    const adminData = adminSnap.exists ? adminSnap.data() : void 0;
    res.json({
      needsAdminSetup: !adminSnap.exists && !envPasscodeActive,
      envPasscodeActive,
      adminEmailHint: adminData?.email
    });
  })
);
app.post(
  "/api/auth/admin-setup",
  asyncHandler(async (req, res) => {
    const adminRef = firestore.collection(COLLECTIONS.adminAuth).doc("admin_1");
    const adminSnap = await adminRef.get();
    const envPasscodeActive = Boolean(getConfiguredAdminPasscode());
    if (adminSnap.exists || envPasscodeActive) {
      res.status(403).json({ error: "Administrator account is already configured." });
      return;
    }
    const { fullName, email, password, stayLoggedIn } = req.body ?? {};
    if (typeof fullName !== "string" || typeof email !== "string" || typeof password !== "string" || fullName.trim().length < 2 || fullName.trim().length > 80 || !email.includes("@") || password.length < 8) {
      res.status(400).json({ error: "Provide a valid full name, email address, and password (minimum 8 characters)." });
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = hashPassword(password);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await adminRef.set({
      username: "Admin",
      fullName: fullName.trim(),
      email: normalizedEmail,
      passwordHash,
      createdAt: nowIso
    });
    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    const { ttlMs, persistent } = resolveSessionTtlMs(stayLoggedIn);
    await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
      userId: "admin_1",
      role: "admin",
      email: normalizedEmail,
      expiresAt: now + ttlMs,
      createdAt: now
    });
    if (persistent) {
      setSessionCookie(req, res, rawToken, ttlMs);
    } else {
      clearSessionCookie(req, res);
    }
    res.json({
      token: rawToken,
      user: {
        id: "admin_1",
        role: "admin",
        fullName: fullName.trim(),
        username: normalizedEmail,
        credentialTier: "Academy Director & Admin"
      }
    });
  })
);
app.post(
  "/api/auth/login",
  asyncHandler(async (req, res) => {
    const clientIp = req.ip || "unknown";
    const { role, username, password, stayLoggedIn } = req.body ?? {};
    const { ttlMs, persistent } = resolveSessionTtlMs(stayLoggedIn);
    if (role !== "admin" && role !== "student" || typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
      res.status(400).json({ error: "Role, username, and password are required." });
      return;
    }
    if (!checkRateLimit(`login:${clientIp}:${username.trim()}`)) {
      res.status(429).json({ error: "Too many authentication attempts. Please wait 15 minutes." });
      return;
    }
    if (role === "admin") {
      const envPasscode = getConfiguredAdminPasscode();
      const adminRef = firestore.collection(COLLECTIONS.adminAuth).doc("admin_1");
      const adminSnap = await adminRef.get();
      const adminRow = adminSnap.exists ? adminSnap.data() : void 0;
      let authenticated = false;
      const normalizedInput = username.trim().toLowerCase();
      const storedEmail = typeof adminRow?.email === "string" ? adminRow.email.trim().toLowerCase() : "";
      const storedUsername = typeof adminRow?.username === "string" ? adminRow.username.trim().toLowerCase() : "";
      if (adminRow) {
        const matchesIdentity = Boolean(storedEmail) && storedEmail === normalizedInput || Boolean(storedUsername) && storedUsername === normalizedInput || normalizedInput === "admin";
        if (matchesIdentity && typeof adminRow.passwordHash === "string" && verifyPassword(password, adminRow.passwordHash)) {
          authenticated = true;
        }
      }
      if (!authenticated && envPasscode) {
        const matchesIdentity = adminRow ? Boolean(storedEmail) && storedEmail === normalizedInput || Boolean(storedUsername) && storedUsername === normalizedInput || normalizedInput === "admin" || normalizedInput === ACADEMY_OWNER_EMAIL : normalizedInput === "admin" || normalizedInput === ACADEMY_OWNER_EMAIL;
        const a = Buffer.from(password);
        const b = Buffer.from(envPasscode);
        if (matchesIdentity && a.length === b.length && crypto3.timingSafeEqual(a, b)) {
          authenticated = true;
        }
      }
      if (!authenticated) {
        res.status(401).json({
          error: !adminRow ? 'No custom Admin password is saved in Firestore yet. Click "Sign in with Google (Gmail)" below or enter your configured ADMIN_PASSCODE secret, then set your Admin password in Overview.' : "Invalid administrator credentials."
        });
        return;
      }
      const resolvedEmail = adminRow?.email || (normalizedInput.includes("@") ? normalizedInput : ACADEMY_OWNER_EMAIL);
      const resolvedName = adminRow?.fullName || "Platform Administrator";
      const { rawToken: rawToken2, tokenHash: tokenHash2 } = generateSessionToken();
      const now2 = Date.now();
      await firestore.collection(COLLECTIONS.sessions).doc(tokenHash2).set({
        userId: "admin_1",
        role: "admin",
        email: resolvedEmail,
        expiresAt: now2 + ttlMs,
        createdAt: now2
      });
      if (persistent) {
        setSessionCookie(req, res, rawToken2, ttlMs);
      } else {
        clearSessionCookie(req, res);
      }
      res.json({
        token: rawToken2,
        user: {
          id: "admin_1",
          role: "admin",
          fullName: resolvedName,
          username: resolvedEmail,
          credentialTier: "Academy Director & Admin"
        }
      });
      return;
    }
    const trimmedUsername = username.trim();
    const studentSnap = trimmedUsername.includes("@") ? await firestore.collection(COLLECTIONS.students).where("email", "==", trimmedUsername.toLowerCase()).limit(1).get() : await firestore.collection(COLLECTIONS.students).where("phone", "==", normalizePhone(trimmedUsername)).limit(1).get();
    const studentDoc = studentSnap.docs[0];
    const student = studentDoc ? studentDoc.data() : void 0;
    if (!studentDoc || !student || student.status !== "active" || !verifyPassword(password, student.passwordHash)) {
      res.status(401).json({ error: "Invalid phone number/email or password." });
      return;
    }
    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
      userId: studentDoc.id,
      role: "student",
      expiresAt: now + ttlMs,
      createdAt: now
    });
    if (persistent) {
      setSessionCookie(req, res, rawToken, ttlMs);
    } else {
      clearSessionCookie(req, res);
    }
    res.json({
      token: rawToken,
      user: {
        id: studentDoc.id,
        role: "student",
        fullName: student.fullName,
        username: student.phone,
        credentialTier: student.credentialTier
      }
    });
  })
);
app.post(
  "/api/auth/google",
  asyncHandler(async (req, res) => {
    const clientIp = req.ip || "unknown";
    const { idToken, role, stayLoggedIn } = req.body ?? {};
    const { ttlMs, persistent } = resolveSessionTtlMs(stayLoggedIn);
    if (role !== "admin" && role !== "student" || typeof idToken !== "string" || idToken.length < 20) {
      res.status(400).json({ error: "Valid Google sign-in token and portal role are required." });
      return;
    }
    if (!checkRateLimit(`google:${clientIp}`, 30, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many Google sign-in attempts. Please wait 15 minutes." });
      return;
    }
    let decoded;
    try {
      decoded = await getFirebaseAdminAuth(adminApp).verifyIdToken(idToken);
    } catch {
      res.status(401).json({ error: "Google sign-in verification failed. Please try again." });
      return;
    }
    if (!decoded.email || decoded.email_verified !== true) {
      res.status(401).json({ error: "Your Google account must have a verified email address." });
      return;
    }
    const googleEmail = decoded.email.trim().toLowerCase();
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc("admin_1").get();
    const adminRow = adminSnap.exists ? adminSnap.data() : void 0;
    const isAuthorizedAdmin = googleEmail === ACADEMY_OWNER_EMAIL || Boolean(adminRow?.email && adminRow.email.toLowerCase() === googleEmail);
    const signInAsAdmin = async () => {
      const resolvedName = adminRow?.fullName || decoded.name || "Platform Administrator";
      const { rawToken: rawToken2, tokenHash: tokenHash2 } = generateSessionToken();
      const now2 = Date.now();
      await firestore.collection(COLLECTIONS.sessions).doc(tokenHash2).set({
        userId: "admin_1",
        role: "admin",
        email: googleEmail,
        expiresAt: now2 + ttlMs,
        createdAt: now2
      });
      if (persistent) {
        setSessionCookie(req, res, rawToken2, ttlMs);
      } else {
        clearSessionCookie(req, res);
      }
      res.json({
        token: rawToken2,
        user: {
          id: "admin_1",
          role: "admin",
          fullName: resolvedName,
          username: googleEmail,
          credentialTier: "Academy Director & Admin"
        }
      });
    };
    if (role === "admin") {
      if (!isAuthorizedAdmin) {
        res.status(401).json({
          error: `The Google account (${googleEmail}) is not authorized as an Academy Administrator.`
        });
        return;
      }
      await signInAsAdmin();
      return;
    }
    const studentSnap = await firestore.collection(COLLECTIONS.students).where("email", "==", googleEmail).limit(1).get();
    const studentDoc = studentSnap.docs[0];
    const student = studentDoc ? studentDoc.data() : void 0;
    if (!studentDoc || !student) {
      if (isAuthorizedAdmin) {
        await signInAsAdmin();
        return;
      }
      res.status(401).json({
        error: `No student profile is linked to ${googleEmail}. Sign in with your phone number and password, or ask your Admin to link your Gmail.`
      });
      return;
    }
    if (student.status !== "active") {
      res.status(401).json({ error: "This student account is currently suspended." });
      return;
    }
    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
      userId: studentDoc.id,
      role: "student",
      expiresAt: now + ttlMs,
      createdAt: now
    });
    if (persistent) {
      setSessionCookie(req, res, rawToken, ttlMs);
    } else {
      clearSessionCookie(req, res);
    }
    res.json({
      token: rawToken,
      user: {
        id: studentDoc.id,
        role: "student",
        fullName: student.fullName,
        username: student.phone,
        credentialTier: student.credentialTier
      }
    });
  })
);
app.get("/api/auth/me", requireAuth, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const ctx = req.sessionCtx;
  res.json({
    user: {
      id: ctx.userId,
      role: ctx.role,
      fullName: ctx.fullName,
      username: ctx.username,
      credentialTier: ctx.credentialTier
    }
  });
});
app.post(
  "/api/auth/logout",
  asyncHandler(async (req, res) => {
    const bearer = getBearerToken(req);
    const cookie = getCookieToken(req);
    if (cookie && !bearer && !isOriginAllowedForCookie(req)) {
      res.status(403).json({ error: "Cross-origin request blocked." });
      return;
    }
    const tokens = /* @__PURE__ */ new Set();
    if (bearer) tokens.add(bearer);
    if (cookie) tokens.add(cookie);
    for (const token of tokens) {
      await firestore.collection(COLLECTIONS.sessions).doc(hashToken(token)).delete().catch(() => {
      });
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  })
);
app.post("/api/admin/drive-token", requireAdmin, (req, res) => {
  const { accessToken } = req.body ?? {};
  if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 4096) {
    res.status(400).json({ error: "Invalid Google Drive access token." });
    return;
  }
  activeAdminDriveAccessToken = accessToken;
  activeAdminDriveConnectedBy = req.sessionCtx.username;
  activeAdminDriveUpdatedAt = Date.now();
  res.json({ connected: true, connectedBy: activeAdminDriveConnectedBy });
});
app.delete("/api/admin/drive-token", requireAdmin, (_req, res) => {
  activeAdminDriveAccessToken = null;
  activeAdminDriveConnectedBy = null;
  activeAdminDriveUpdatedAt = 0;
  res.json({ connected: false });
});
app.get("/api/admin/drive-status", requireAdmin, (_req, res) => {
  const fresh = Boolean(activeAdminDriveAccessToken && Date.now() - activeAdminDriveUpdatedAt < 55 * 60 * 1e3);
  res.json({
    connected: fresh,
    connectedBy: fresh ? activeAdminDriveConnectedBy : null
  });
});
app.get(
  "/api/admin/account",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc("admin_1").get();
    const data = adminSnap.exists ? adminSnap.data() : void 0;
    res.json({
      hasSavedPassword: adminSnap.exists,
      fullName: data?.fullName || req.sessionCtx.fullName,
      email: data?.email || req.sessionCtx.username,
      username: data?.username || "Admin"
    });
  })
);
app.put(
  "/api/admin/account",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { fullName, email, password } = req.body ?? {};
    if (typeof fullName !== "string" || typeof email !== "string" || typeof password !== "string" || fullName.trim().length < 2 || fullName.trim().length > 80 || !email.includes("@") || password.length < 8 || password.length > 200) {
      res.status(400).json({ error: "Provide a valid full name, email address, and password (minimum 8 characters)." });
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = hashPassword(password);
    const adminRef = firestore.collection(COLLECTIONS.adminAuth).doc("admin_1");
    const existing = await adminRef.get();
    const createdAt = existing.exists ? existing.data()?.createdAt || (/* @__PURE__ */ new Date()).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
    await adminRef.set({
      username: "Admin",
      fullName: fullName.trim(),
      email: normalizedEmail,
      passwordHash,
      createdAt
    });
    res.json({
      ok: true,
      hasSavedPassword: true,
      fullName: fullName.trim(),
      email: normalizedEmail
    });
  })
);
app.get(
  "/api/admin/students",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const vaultKey = await getCredentialVaultKey();
    const [studentsSnap, unlocksSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).orderBy("createdAt", "desc").limit(200).get(),
      firestore.collection(COLLECTIONS.studentModuleUnlocks).get()
    ]);
    const unlockMap = /* @__PURE__ */ new Map();
    for (const uDoc of unlocksSnap.docs) {
      const u = uDoc.data();
      const arr = unlockMap.get(u.studentId) || [];
      arr.push(u.moduleId);
      unlockMap.set(u.studentId, arr);
    }
    res.json({
      students: studentsSnap.docs.map((docSnap) => {
        const s = docSnap.data();
        return {
          id: docSnap.id,
          fullName: s.fullName,
          phone: s.phone,
          email: s.email || null,
          credentialTier: s.credentialTier,
          assignedPassword: s.passwordEncrypted ? decryptCredential(s.passwordEncrypted, vaultKey) : null,
          passwordUpdatedAt: s.passwordUpdatedAt || null,
          status: s.status,
          createdAt: s.createdAt,
          unlockedModuleIds: unlockMap.get(docSnap.id) || []
        };
      })
    });
  })
);
app.post(
  "/api/admin/students",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { fullName, phone, email, credentialTier, initialModuleIds } = req.body ?? {};
    if (typeof fullName !== "string" || typeof phone !== "string" || fullName.trim().length < 2 || fullName.trim().length > 100 || !isValidPhone(phone)) {
      res.status(400).json({ error: "Valid full name and phone number (7\u201315 digits) are required." });
      return;
    }
    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
      res.status(400).json({ error: "A valid student Gmail address is required." });
      return;
    }
    const normalizedPhone = normalizePhone(phone);
    const existingSnap = await firestore.collection(COLLECTIONS.students).where("phone", "==", normalizedPhone).limit(1).get();
    if (!existingSnap.empty) {
      res.status(409).json({ error: "A student account with this phone number already exists." });
      return;
    }
    const existingEmailSnap = await firestore.collection(COLLECTIONS.students).where("email", "==", normalizedEmail).limit(1).get();
    if (!existingEmailSnap.empty) {
      res.status(409).json({ error: "A student account with this Gmail address already exists." });
      return;
    }
    const tier = typeof credentialTier === "string" && credentialTier.trim().length > 0 ? credentialTier.trim().slice(0, 80) : "Clinical Dietitian (RD)";
    const vaultKey = await getCredentialVaultKey();
    const generatedPassword = generateSecureStudentPassword();
    const passwordHash = hashPassword(generatedPassword);
    const passwordEncrypted = encryptCredential(generatedPassword, vaultKey);
    const id = `stu_${crypto3.randomUUID().slice(0, 12)}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const batch = firestore.batch();
    const studentPayload = {
      fullName: fullName.trim(),
      phone: normalizedPhone,
      credentialTier: tier,
      passwordHash,
      passwordEncrypted,
      status: "active",
      unlockVersion: Date.now(),
      createdAt: nowIso
    };
    if (normalizedEmail) {
      studentPayload.email = normalizedEmail;
    }
    batch.set(firestore.collection(COLLECTIONS.students).doc(id), studentPayload);
    const unlockedModuleIds = [];
    if (Array.isArray(initialModuleIds)) {
      for (const modId of initialModuleIds) {
        if (typeof modId === "string") {
          const modSnap = await firestore.collection(COLLECTIONS.modules).doc(modId).get();
          if (modSnap.exists) {
            batch.set(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${id}_${modId}`), {
              studentId: id,
              moduleId: modId,
              unlockedBy: "admin_1",
              unlockedAt: nowIso
            });
            unlockedModuleIds.push(modId);
          }
        }
      }
    }
    await batch.commit();
    res.status(201).json({
      student: {
        id,
        fullName: fullName.trim(),
        phone: normalizedPhone,
        email: normalizedEmail,
        credentialTier: tier,
        assignedPassword: generatedPassword,
        status: "active",
        createdAt: nowIso,
        unlockedModuleIds
      },
      generatedPassword
    });
  })
);
app.patch(
  "/api/admin/students/:studentId/email",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const { email } = req.body ?? {};
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
      res.status(400).json({ error: "A valid student Gmail address is required." });
      return;
    }
    const existingEmailSnap = await firestore.collection(COLLECTIONS.students).where("email", "==", normalizedEmail).limit(1).get();
    if (!existingEmailSnap.empty && existingEmailSnap.docs[0].id !== studentId) {
      res.status(409).json({ error: "Another student account is already linked to this Gmail address." });
      return;
    }
    await studentRef.update({ email: normalizedEmail, unlockVersion: Date.now() });
    res.json({ ok: true, email: normalizedEmail });
  })
);
app.post(
  "/api/admin/students/:studentId/reset-credentials",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    const student = studentSnap.data();
    const vaultKey = await getCredentialVaultKey();
    const generatedPassword = generateSecureStudentPassword();
    const passwordHash = hashPassword(generatedPassword);
    const passwordEncrypted = encryptCredential(generatedPassword, vaultKey);
    await studentRef.update({
      passwordHash,
      passwordEncrypted
    });
    await deleteCollectionMatches(COLLECTIONS.sessions, "userId", studentId);
    res.json({
      phone: student.phone,
      fullName: student.fullName,
      generatedPassword
    });
  })
);
app.patch(
  "/api/admin/students/:studentId/status",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const { status } = req.body ?? {};
    if (status !== "active" && status !== "suspended") {
      res.status(400).json({ error: "Invalid status value." });
      return;
    }
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const snap = await studentRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    await studentRef.update({ status, unlockVersion: Date.now() });
    if (status === "suspended") {
      await deleteCollectionMatches(COLLECTIONS.sessions, "userId", studentId);
    }
    res.json({ ok: true, status });
  })
);
app.post(
  "/api/admin/unlocks",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId, moduleIds, unlock } = req.body ?? {};
    if (typeof studentId !== "string" || !Array.isArray(moduleIds) || typeof unlock !== "boolean") {
      res.status(400).json({ error: "studentId, moduleIds array, and unlock boolean are required." });
      return;
    }
    const studentSnap = await firestore.collection(COLLECTIONS.students).doc(studentId).get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const batch = firestore.batch();
    if (unlock) {
      for (const modId of moduleIds) {
        if (typeof modId === "string") {
          const modSnap = await firestore.collection(COLLECTIONS.modules).doc(modId).get();
          if (modSnap.exists) {
            batch.set(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${studentId}_${modId}`), {
              studentId,
              moduleId: modId,
              unlockedBy: "admin_1",
              unlockedAt: nowIso
            });
          }
        }
      }
    } else {
      for (const modId of moduleIds) {
        if (typeof modId === "string") {
          batch.delete(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${studentId}_${modId}`));
        }
      }
    }
    batch.set(
      firestore.collection(COLLECTIONS.students).doc(studentId),
      { unlockVersion: Date.now() },
      { merge: true }
    );
    await batch.commit();
    const updatedSnap = await firestore.collection(COLLECTIONS.studentModuleUnlocks).where("studentId", "==", studentId).get();
    res.json({
      unlockedModuleIds: updatedSnap.docs.map((d) => d.data().moduleId)
    });
  })
);
app.get(
  "/api/admin/courses",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    await seedInitialCurriculum().catch(() => {
    });
    const [coursesSnap, modulesSnap, quizzesSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.courses).orderBy("createdAt", "desc").limit(100).get(),
      firestore.collection(COLLECTIONS.modules).orderBy("orderIndex", "asc").get(),
      firestore.collection(COLLECTIONS.quizzes).get()
    ]);
    const modulesList = modulesSnap.docs.map((d) => ({
      ...d.data(),
      id: d.id
    }));
    const quizzesList = quizzesSnap.docs.map((d) => ({
      ...d.data(),
      id: d.id
    }));
    res.json({
      courses: coursesSnap.docs.map((cDoc) => {
        const c = cDoc.data();
        return {
          id: cDoc.id,
          title: c.title,
          track: c.track,
          description: c.description,
          ceCredits: c.ceCredits,
          coverImage: c.coverImage,
          certificateConfig: c.certificateConfig,
          isPublished: Boolean(c.isPublished),
          createdAt: c.createdAt,
          modules: modulesList.filter((m) => m.courseId === cDoc.id).map((m) => ({
            id: m.id,
            courseId: m.courseId,
            orderIndex: m.orderIndex,
            title: m.title,
            summary: m.summary || "",
            evidenceNotes: m.evidenceNotes || "",
            driveVideoId: m.driveVideoId || "",
            driveVideoName: m.driveVideoName || "",
            driveMaterialId: m.driveMaterialId || "",
            driveMaterialName: m.driveMaterialName || "",
            driveMaterialMime: m.driveMaterialMime || "",
            durationMinutes: m.durationMinutes
          })),
          quizzes: quizzesList.filter((q) => q.courseId === cDoc.id).map((q) => ({
            id: q.id,
            courseId: q.courseId,
            moduleId: q.moduleId ?? null,
            isFinalExam: Boolean(q.isFinalExam),
            title: q.title,
            passingScore: q.passingScore,
            questions: Array.isArray(q.questions) ? q.questions : []
          }))
        };
      })
    });
  })
);
app.post(
  "/api/admin/courses",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { title, track, description, ceCredits, coverImage, certificateConfig } = req.body ?? {};
    if (typeof title !== "string" || typeof track !== "string" || typeof description !== "string" || title.trim().length < 3 || title.trim().length > 140) {
      res.status(400).json({ error: "Course title, track, and description are required." });
      return;
    }
    const id = `course_${crypto3.randomUUID().slice(0, 10)}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const safeCover = typeof coverImage === "string" && coverImage.startsWith("/src/assets/images/") ? coverImage : "/src/assets/images/course_medical_nutrition_1796445110340.jpg";
    const safeCertConfig = {
      title: String(certificateConfig?.title || "Certificate of Clinical Mastery").slice(0, 100),
      subtitle: String(certificateConfig?.subtitle || title.trim()).slice(0, 120),
      signatoryName: String(certificateConfig?.signatoryName || "Dr. Nadia Al-Mansoor, PhD, RD").slice(0, 80),
      signatoryTitle: String(certificateConfig?.signatoryTitle || "Clinical Curriculum Director \xB7 NuEra Academy").slice(
        0,
        100
      ),
      accreditationCode: String(certificateConfig?.accreditationCode || `NUERA-${Date.now().toString().slice(-6)}`).slice(
        0,
        40
      ),
      accentColor: /^#[0-9A-Fa-f]{6}$/.test(certificateConfig?.accentColor) ? certificateConfig.accentColor : "#007B8A",
      sealText: String(certificateConfig?.sealText || "NUERA CERTIFIED").slice(0, 40),
      templateStyle: ["clinical-classic", "modern-ribbon", "executive-dark"].includes(certificateConfig?.templateStyle) ? certificateConfig.templateStyle : "clinical-classic"
    };
    await firestore.collection(COLLECTIONS.courses).doc(id).set({
      title: title.trim(),
      track: track.trim().slice(0, 80),
      description: description.trim().slice(0, 1e3),
      ceCredits: Number(ceCredits) > 0 ? Number(ceCredits) : 2,
      coverImage: safeCover,
      certificateConfig: safeCertConfig,
      isPublished: true,
      createdAt: nowIso
    });
    await bumpCurriculumVersion().catch(() => {
    });
    res.status(201).json({ id });
  })
);
app.put(
  "/api/admin/courses/:courseId",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { courseId } = req.params;
    const courseRef = firestore.collection(COLLECTIONS.courses).doc(courseId);
    const existing = await courseRef.get();
    if (!existing.exists) {
      res.status(404).json({ error: "Course not found." });
      return;
    }
    const { title, track, description, ceCredits, certificateConfig } = req.body ?? {};
    if (typeof title !== "string" || typeof track !== "string" || typeof description !== "string") {
      res.status(400).json({ error: "Invalid course update payload." });
      return;
    }
    const safeCertConfig = {
      title: String(certificateConfig?.title || "Certificate of Clinical Mastery").slice(0, 100),
      subtitle: String(certificateConfig?.subtitle || title.trim()).slice(0, 120),
      signatoryName: String(certificateConfig?.signatoryName || "Dr. Nadia Al-Mansoor, PhD, RD").slice(0, 80),
      signatoryTitle: String(certificateConfig?.signatoryTitle || "Clinical Curriculum Director \xB7 NuEra Academy").slice(
        0,
        100
      ),
      accreditationCode: String(certificateConfig?.accreditationCode || "NUERA-CEU-2026").slice(0, 40),
      accentColor: /^#[0-9A-Fa-f]{6}$/.test(certificateConfig?.accentColor) ? certificateConfig.accentColor : "#007B8A",
      sealText: String(certificateConfig?.sealText || "NUERA CERTIFIED").slice(0, 40),
      templateStyle: ["clinical-classic", "modern-ribbon", "executive-dark"].includes(certificateConfig?.templateStyle) ? certificateConfig.templateStyle : "clinical-classic"
    };
    await courseRef.update({
      title: title.trim().slice(0, 140),
      track: track.trim().slice(0, 80),
      description: description.trim().slice(0, 1e3),
      ceCredits: Number(ceCredits) > 0 ? Number(ceCredits) : 2,
      certificateConfig: safeCertConfig
    });
    await bumpCurriculumVersion().catch(() => {
    });
    res.json({ ok: true });
  })
);
app.post(
  "/api/admin/courses/:courseId/modules",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { courseId } = req.params;
    const courseSnap = await firestore.collection(COLLECTIONS.courses).doc(courseId).get();
    if (!courseSnap.exists) {
      res.status(404).json({ error: "Course not found." });
      return;
    }
    const {
      title,
      summary,
      evidenceNotes,
      driveVideoId,
      driveVideoName,
      driveMaterialId,
      driveMaterialName,
      driveMaterialMime,
      durationMinutes
    } = req.body ?? {};
    if (typeof title !== "string" || title.trim().length < 2) {
      res.status(400).json({ error: "Module title is required." });
      return;
    }
    const safeVideoId = typeof driveVideoId === "string" ? extractDriveFileId(driveVideoId) : "";
    const safeMatId = typeof driveMaterialId === "string" ? extractDriveFileId(driveMaterialId) : "";
    const courseModsSnap = await firestore.collection(COLLECTIONS.modules).where("courseId", "==", courseId).get();
    const maxIdx = courseModsSnap.docs.reduce(
      (max, d) => Math.max(max, Number(d.data().orderIndex || 0)),
      0
    );
    const modId = `mod_${crypto3.randomUUID().slice(0, 10)}`;
    await firestore.collection(COLLECTIONS.modules).doc(modId).set({
      courseId,
      orderIndex: maxIdx + 1,
      title: title.trim().slice(0, 140),
      summary: String(summary || "").trim().slice(0, 1e3),
      evidenceNotes: String(evidenceNotes || "").trim().slice(0, 2e3),
      driveVideoId: safeVideoId,
      driveVideoName: String(driveVideoName || "").slice(0, 180),
      driveMaterialId: safeMatId,
      driveMaterialName: String(driveMaterialName || "").slice(0, 180),
      driveMaterialMime: String(driveMaterialMime || "").slice(0, 120),
      durationMinutes: Math.max(5, Math.min(300, Number(durationMinutes) || 25))
    });
    await bumpCurriculumVersion().catch(() => {
    });
    res.status(201).json({ id: modId });
  })
);
app.put(
  "/api/admin/modules/:moduleId",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { moduleId } = req.params;
    const modRef = firestore.collection(COLLECTIONS.modules).doc(moduleId);
    const existing = await modRef.get();
    if (!existing.exists) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    const {
      title,
      summary,
      evidenceNotes,
      driveVideoId,
      driveVideoName,
      driveMaterialId,
      driveMaterialName,
      driveMaterialMime,
      durationMinutes,
      orderIndex
    } = req.body ?? {};
    if (typeof title !== "string" || title.trim().length < 2) {
      res.status(400).json({ error: "Module title must be at least 2 characters." });
      return;
    }
    const existingData = existing.data();
    const safeVideoId = typeof driveVideoId === "string" ? extractDriveFileId(driveVideoId) : "";
    const safeMatId = typeof driveMaterialId === "string" ? extractDriveFileId(driveMaterialId) : "";
    const parsedOrder = typeof orderIndex === "number" && Number.isFinite(orderIndex) && orderIndex >= 1 ? Math.min(200, Math.round(orderIndex)) : existingData.orderIndex || 1;
    await modRef.update({
      orderIndex: parsedOrder,
      title: title.trim().slice(0, 140),
      summary: String(summary || "").trim().slice(0, 1e3),
      evidenceNotes: String(evidenceNotes || "").trim().slice(0, 2e3),
      driveVideoId: safeVideoId,
      driveVideoName: String(driveVideoName || "").slice(0, 180),
      driveMaterialId: safeMatId,
      driveMaterialName: String(driveMaterialName || "").slice(0, 180),
      driveMaterialMime: String(driveMaterialMime || "").slice(0, 120),
      durationMinutes: Math.max(5, Math.min(300, Number(durationMinutes) || 25))
    });
    await bumpCurriculumVersion().catch(() => {
    });
    res.json({ ok: true });
  })
);
app.delete(
  "/api/admin/modules/:moduleId",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { moduleId } = req.params;
    await firestore.collection(COLLECTIONS.modules).doc(moduleId).delete();
    await Promise.all([
      deleteCollectionMatches(COLLECTIONS.studentModuleUnlocks, "moduleId", moduleId),
      deleteCollectionMatches(COLLECTIONS.moduleCompletions, "moduleId", moduleId)
    ]);
    await bumpCurriculumVersion().catch(() => {
    });
    res.json({ ok: true });
  })
);
app.post(
  "/api/admin/quizzes",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { courseId, moduleId, isFinalExam, title, passingScore, questions } = req.body ?? {};
    if (typeof courseId !== "string" || typeof title !== "string" || !Array.isArray(questions) || questions.length === 0) {
      res.status(400).json({ error: "Course, title, and at least one question are required." });
      return;
    }
    const sanitizedQuestions = questions.slice(0, 40).map((q, idx) => ({
      id: String(q.id || `q_${idx + 1}`),
      prompt: String(q.prompt || "").trim().slice(0, 500),
      options: Array.isArray(q.options) ? q.options.slice(0, 6).map((o) => String(o).trim().slice(0, 240)) : [],
      correctIndex: Math.max(0, Number(q.correctIndex) || 0),
      rationale: String(q.rationale || "").trim().slice(0, 600)
    }));
    const quizId = `quiz_${crypto3.randomUUID().slice(0, 10)}`;
    await firestore.collection(COLLECTIONS.quizzes).doc(quizId).set({
      courseId,
      moduleId: isFinalExam ? null : moduleId || null,
      isFinalExam: Boolean(isFinalExam),
      title: title.trim().slice(0, 140),
      passingScore: Math.max(50, Math.min(100, Number(passingScore) || 80)),
      questions: sanitizedQuestions
    });
    await bumpCurriculumVersion().catch(() => {
    });
    res.status(201).json({ id: quizId });
  })
);
app.delete(
  "/api/admin/quizzes/:quizId",
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { quizId } = req.params;
    await firestore.collection(COLLECTIONS.quizzes).doc(quizId).delete();
    await deleteCollectionMatches(COLLECTIONS.quizAttempts, "quizId", quizId);
    await bumpCurriculumVersion().catch(() => {
    });
    res.json({ ok: true });
  })
);
app.get(
  "/api/admin/overview",
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const [studentsCountSnap, coursesCountSnap, certsCountSnap, attemptsSnap, recentCertsSnap, studentsSnap, coursesSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).count().get(),
      firestore.collection(COLLECTIONS.courses).count().get(),
      firestore.collection(COLLECTIONS.certificates).count().get(),
      firestore.collection(COLLECTIONS.quizAttempts).limit(500).get(),
      firestore.collection(COLLECTIONS.certificates).orderBy("issuedAt", "desc").limit(20).get(),
      firestore.collection(COLLECTIONS.students).limit(200).get(),
      firestore.collection(COLLECTIONS.courses).limit(100).get()
    ]);
    const attempts = attemptsSnap.docs.map((d) => d.data());
    const avgScore = attempts.length > 0 ? Math.round(attempts.reduce((a, b) => a + b.score, 0) / attempts.length) : 0;
    const studentMap = /* @__PURE__ */ new Map();
    for (const sDoc of studentsSnap.docs) {
      const s = sDoc.data();
      studentMap.set(sDoc.id, { fullName: s.fullName, phone: s.phone });
    }
    const courseMap = /* @__PURE__ */ new Map();
    for (const cDoc of coursesSnap.docs) {
      courseMap.set(cDoc.id, String(cDoc.data().title || ""));
    }
    const recentCerts = recentCertsSnap.docs.map((cDoc) => {
      const cert2 = cDoc.data();
      const st = studentMap.get(cert2.studentId);
      return {
        id: cDoc.id,
        verification_code: cert2.verificationCode,
        score: cert2.score,
        issued_at: cert2.issuedAt,
        student_name: st?.fullName || "Practitioner",
        student_phone: st?.phone || "",
        course_title: courseMap.get(cert2.courseId) || "Clinical Track"
      };
    });
    res.json({
      metrics: {
        studentsCount: studentsCountSnap.data().count,
        coursesCount: coursesCountSnap.data().count,
        certsCount: certsCountSnap.data().count,
        avgScore,
        totalAttempts: attempts.length
      },
      recentCerts
    });
  })
);
app.get(
  "/api/student/sync-status",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ctx = req.sessionCtx;
    const metaRef = firestore.collection(COLLECTIONS.serverConfig).doc("curriculum_meta");
    if (ctx.role === "admin") {
      const metaSnap2 = await metaRef.get();
      const curriculumVersion2 = Number(metaSnap2.exists ? metaSnap2.data()?.curriculumVersion : 0) || 0;
      res.json({ unlockVersion: 0, curriculumVersion: curriculumVersion2, status: "active" });
      return;
    }
    const [studentSnap, metaSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
      metaRef.get()
    ]);
    if (!studentSnap.exists) {
      res.status(401).json({ error: "Student account is unavailable." });
      return;
    }
    const studentData = studentSnap.data();
    if (studentData.status !== "active") {
      res.status(401).json({ error: "This student account is currently suspended." });
      return;
    }
    const unlockVersion = Number(studentData.unlockVersion) || 0;
    const curriculumVersion = Number(metaSnap.exists ? metaSnap.data()?.curriculumVersion : 0) || 0;
    res.json({ unlockVersion, curriculumVersion, status: studentData.status });
  })
);
app.get(
  "/api/student/dashboard",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    await seedInitialCurriculum().catch(() => {
    });
    const ctx = req.sessionCtx;
    const isAdminPreview = ctx.role === "admin";
    const [coursesSnap, modulesSnap, quizzesSnap, metaSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.courses).where("isPublished", "==", true).limit(100).get(),
      firestore.collection(COLLECTIONS.modules).orderBy("orderIndex", "asc").get(),
      firestore.collection(COLLECTIONS.quizzes).get(),
      firestore.collection(COLLECTIONS.serverConfig).doc("curriculum_meta").get()
    ]);
    const curriculumVersion = Number(metaSnap.exists ? metaSnap.data()?.curriculumVersion : 0) || 0;
    let unlockVersion = 0;
    const courses = coursesSnap.docs.map((d) => ({ ...d.data(), id: d.id })).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    const modules = modulesSnap.docs.map((d) => ({
      ...d.data(),
      id: d.id
    }));
    const quizzes = quizzesSnap.docs.map((d) => ({
      ...d.data(),
      id: d.id
    }));
    const unlockSet = /* @__PURE__ */ new Set();
    const completedSet = /* @__PURE__ */ new Set();
    let attempts = [];
    let certificates = [];
    if (!isAdminPreview) {
      const [studentSnap, unlocksSnap, completionsSnap, attemptsSnap, certsSnap] = await Promise.all([
        firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
        firestore.collection(COLLECTIONS.studentModuleUnlocks).where("studentId", "==", ctx.userId).get(),
        firestore.collection(COLLECTIONS.moduleCompletions).where("studentId", "==", ctx.userId).get(),
        firestore.collection(COLLECTIONS.quizAttempts).where("studentId", "==", ctx.userId).get(),
        firestore.collection(COLLECTIONS.certificates).where("studentId", "==", ctx.userId).get()
      ]);
      unlockVersion = Number(studentSnap.exists ? studentSnap.data()?.unlockVersion : 0) || 0;
      for (const u of unlocksSnap.docs) unlockSet.add(u.data().moduleId);
      for (const c of completionsSnap.docs) completedSet.add(c.data().moduleId);
      attempts = attemptsSnap.docs.map((a) => a.data()).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      certificates = certsSnap.docs.map((c) => ({ ...c.data(), id: c.id })).sort((a, b) => String(b.issuedAt || "").localeCompare(String(a.issuedAt || "")));
    }
    const courseById = new Map(courses.map((c) => [c.id, c]));
    const hydratedCourses = courses.map((course) => {
      const courseModules = modules.filter((m) => m.courseId === course.id);
      const unlockedCount = isAdminPreview ? courseModules.length : courseModules.filter((m) => unlockSet.has(m.id)).length;
      const completedCount = isAdminPreview ? 0 : courseModules.filter((m) => completedSet.has(m.id)).length;
      const allModulesUnlocked = courseModules.length > 0 && unlockedCount === courseModules.length;
      const safeModules = courseModules.map((m) => {
        const unlocked = isAdminPreview || unlockSet.has(m.id);
        if (!unlocked) {
          return {
            id: m.id,
            courseId: m.courseId,
            orderIndex: m.orderIndex,
            title: m.title,
            durationMinutes: m.durationMinutes,
            locked: true,
            completed: false
          };
        }
        return {
          id: m.id,
          courseId: m.courseId,
          orderIndex: m.orderIndex,
          title: m.title,
          summary: m.summary || "",
          evidenceNotes: m.evidenceNotes || "",
          hasVideo: Boolean(m.driveVideoId),
          driveVideoId: m.driveVideoId || "",
          driveVideoName: m.driveVideoName || "",
          hasMaterial: Boolean(m.driveMaterialId),
          driveMaterialId: m.driveMaterialId || "",
          driveMaterialName: m.driveMaterialName || "",
          driveMaterialMime: m.driveMaterialMime || "",
          durationMinutes: m.durationMinutes,
          locked: false,
          completed: completedSet.has(m.id)
        };
      });
      const courseQuizzes = quizzes.filter((q) => q.courseId === course.id).map((q) => {
        const isFinal = Boolean(q.isFinalExam);
        const quizUnlocked = isAdminPreview || (isFinal ? allModulesUnlocked : Boolean(q.moduleId && unlockSet.has(q.moduleId)));
        const attempt = attempts.find((a) => a.quizId === q.id);
        const bestAttempt = attempts.filter((a) => a.quizId === q.id).sort((a, b) => b.score - a.score)[0];
        const rawQuestions = Array.isArray(q.questions) ? q.questions : [];
        if (!quizUnlocked) {
          return {
            id: q.id,
            courseId: q.courseId,
            moduleId: q.moduleId ?? null,
            isFinalExam: isFinal,
            title: q.title,
            passingScore: q.passingScore,
            locked: true,
            questionCount: rawQuestions.length,
            questions: [],
            bestScore: null,
            passed: false
          };
        }
        const parsedQuestions = rawQuestions.map((item) => ({
          id: item.id,
          prompt: item.prompt,
          options: item.options
        }));
        return {
          id: q.id,
          courseId: q.courseId,
          moduleId: q.moduleId ?? null,
          isFinalExam: isFinal,
          title: q.title,
          passingScore: q.passingScore,
          locked: false,
          questionCount: parsedQuestions.length,
          questions: parsedQuestions,
          bestScore: bestAttempt ? bestAttempt.score : null,
          passed: Boolean(attempt && attempts.some((a) => a.quizId === q.id && a.passed))
        };
      });
      return {
        id: course.id,
        title: course.title,
        track: course.track,
        description: course.description,
        ceCredits: course.ceCredits,
        coverImage: course.coverImage,
        certificateConfig: course.certificateConfig,
        totalModules: courseModules.length,
        unlockedModules: unlockedCount,
        completedModules: completedCount,
        modules: safeModules,
        quizzes: courseQuizzes
      };
    });
    res.json({
      syncVersions: { unlockVersion, curriculumVersion },
      courses: hydratedCourses,
      certificates: certificates.map((cert2) => {
        const course = courseById.get(cert2.courseId);
        return {
          id: cert2.id,
          verificationCode: cert2.verificationCode,
          courseId: cert2.courseId,
          courseTitle: course?.title || "Clinical Course",
          track: course?.track || "Clinical & Medical Nutrition",
          ceCredits: course?.ceCredits || 0,
          score: cert2.score,
          issuedAt: cert2.issuedAt,
          studentName: ctx.fullName,
          studentUsername: ctx.username,
          credentialTier: ctx.credentialTier,
          certificateConfig: course?.certificateConfig || {}
        };
      })
    });
  })
);
app.get(
  "/api/student/profile",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ctx = req.sessionCtx;
    if (ctx.role === "admin") {
      const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc("admin_1").get();
      const adminData = adminSnap.exists ? adminSnap.data() : void 0;
      res.json({
        profile: {
          id: ctx.userId,
          fullName: adminData?.fullName || ctx.fullName,
          phone: ctx.username,
          email: adminData?.email || ctx.username,
          credentialTier: ctx.credentialTier,
          status: "active",
          createdAt: adminData?.createdAt || null,
          passwordUpdatedAt: null,
          role: "admin"
        },
        completions: [],
        quizAttempts: []
      });
      return;
    }
    const [studentSnap, completionsSnap, attemptsSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
      firestore.collection(COLLECTIONS.moduleCompletions).where("studentId", "==", ctx.userId).get(),
      firestore.collection(COLLECTIONS.quizAttempts).where("studentId", "==", ctx.userId).get()
    ]);
    if (!studentSnap.exists) {
      res.status(404).json({ error: "Student profile not found." });
      return;
    }
    const student = studentSnap.data();
    const completions = completionsSnap.docs.map((d) => {
      const data = d.data();
      return { moduleId: data.moduleId, completedAt: data.completedAt };
    }).sort((a, b) => String(b.completedAt || "").localeCompare(String(a.completedAt || "")));
    const quizAttempts = attemptsSnap.docs.map((d) => {
      const data = d.data();
      return {
        quizId: data.quizId,
        courseId: data.courseId,
        score: data.score,
        passed: Boolean(data.passed),
        submittedAt: data.submittedAt
      };
    }).sort((a, b) => String(b.submittedAt || "").localeCompare(String(a.submittedAt || "")));
    res.json({
      profile: {
        id: studentSnap.id,
        fullName: student.fullName,
        phone: student.phone,
        email: student.email || null,
        credentialTier: student.credentialTier,
        status: student.status,
        createdAt: student.createdAt || null,
        passwordUpdatedAt: student.passwordUpdatedAt || null,
        role: "student"
      },
      completions,
      quizAttempts
    });
  })
);
app.post(
  "/api/student/change-password",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    if (ctx.role !== "student") {
      res.status(403).json({ error: "Administrator passwords can be updated inside Admin Studio \u2192 Overview." });
      return;
    }
    if (!checkRateLimit(`pwchange:${ctx.userId}`, 10, 15 * 60 * 1e3)) {
      res.status(429).json({ error: "Too many password change attempts. Please wait 15 minutes." });
      return;
    }
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== "string" || typeof newPassword !== "string") {
      res.status(400).json({ error: "Current password and new password are required." });
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: "New password must be between 8 and 128 characters." });
      return;
    }
    const studentRef = firestore.collection(COLLECTIONS.students).doc(ctx.userId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: "Student account not found." });
      return;
    }
    const student = studentSnap.data();
    if (student.status !== "active") {
      res.status(401).json({ error: "This student account is currently suspended." });
      return;
    }
    if (!verifyPassword(currentPassword, student.passwordHash)) {
      res.status(401).json({ error: "Your current password is incorrect." });
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({ error: "Choose a new password that differs from your current password." });
      return;
    }
    const vaultKey = await getCredentialVaultKey();
    const passwordHash = hashPassword(newPassword);
    const passwordEncrypted = encryptCredential(newPassword, vaultKey);
    const passwordUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
    await studentRef.update({
      passwordHash,
      passwordEncrypted,
      passwordUpdatedAt
    });
    const sessionsSnap = await firestore.collection(COLLECTIONS.sessions).where("userId", "==", ctx.userId).get();
    if (!sessionsSnap.empty) {
      const batch = firestore.batch();
      for (const sDoc of sessionsSnap.docs) {
        if (sDoc.id !== ctx.tokenHash) {
          batch.delete(sDoc.ref);
        }
      }
      await batch.commit();
    }
    res.json({ ok: true, passwordUpdatedAt });
  })
);
app.post(
  "/api/student/modules/:moduleId/complete",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    const { moduleId } = req.params;
    if (ctx.role === "admin") {
      res.json({ ok: true });
      return;
    }
    const unlockSnap = await firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${ctx.userId}_${moduleId}`).get();
    if (!unlockSnap.exists) {
      res.status(403).json({ error: "This module has not been unlocked for your subscription." });
      return;
    }
    const compRef = firestore.collection(COLLECTIONS.moduleCompletions).doc(`${ctx.userId}_${moduleId}`);
    const compSnap = await compRef.get();
    if (!compSnap.exists) {
      await compRef.set({
        studentId: ctx.userId,
        moduleId,
        completedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    res.json({ ok: true });
  })
);
app.post(
  "/api/student/quizzes/:quizId/submit",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    const { quizId } = req.params;
    const { answers } = req.body ?? {};
    const quizSnap = await firestore.collection(COLLECTIONS.quizzes).doc(quizId).get();
    if (!quizSnap.exists) {
      res.status(404).json({ error: "Assessment not found." });
      return;
    }
    const quiz = quizSnap.data();
    if (ctx.role === "student") {
      if (quiz.isFinalExam) {
        const [courseModsSnap, unlockedSnap] = await Promise.all([
          firestore.collection(COLLECTIONS.modules).where("courseId", "==", quiz.courseId).get(),
          firestore.collection(COLLECTIONS.studentModuleUnlocks).where("studentId", "==", ctx.userId).get()
        ]);
        const unlockSet = new Set(unlockedSnap.docs.map((u) => u.data().moduleId));
        if (courseModsSnap.empty || !courseModsSnap.docs.every((m) => unlockSet.has(m.id))) {
          res.status(403).json({ error: "All course modules must be unlocked to take the final exam." });
          return;
        }
      } else if (quiz.moduleId) {
        const unlockSnap = await firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${ctx.userId}_${quiz.moduleId}`).get();
        if (!unlockSnap.exists) {
          res.status(403).json({ error: "Module is locked." });
          return;
        }
      }
    }
    const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
    const submittedMap = answers && typeof answers === "object" ? answers : {};
    let correctCount = 0;
    const feedback = questions.map((q) => {
      const selected = Number(submittedMap[q.id]);
      const isCorrect = selected === q.correctIndex;
      if (isCorrect) correctCount += 1;
      return {
        questionId: q.id,
        selectedIndex: Number.isFinite(selected) ? selected : -1,
        correctIndex: q.correctIndex,
        isCorrect,
        rationale: q.rationale
      };
    });
    const score = questions.length > 0 ? Math.round(correctCount / questions.length * 100) : 0;
    const passed = score >= quiz.passingScore;
    let issuedCertificate = null;
    if (ctx.role === "student") {
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      const attemptId = `att_${crypto3.randomUUID().slice(0, 10)}`;
      await firestore.collection(COLLECTIONS.quizAttempts).doc(attemptId).set({
        studentId: ctx.userId,
        quizId,
        courseId: quiz.courseId,
        score,
        passed,
        answers: submittedMap,
        submittedAt: nowIso
      });
      if (passed && quiz.isFinalExam) {
        const existingCertSnap = await firestore.collection(COLLECTIONS.certificates).where("studentId", "==", ctx.userId).where("courseId", "==", quiz.courseId).limit(1).get();
        if (existingCertSnap.empty) {
          const certId = `cert_${crypto3.randomUUID().slice(0, 10)}`;
          const code = generateCertificateCode();
          await firestore.collection(COLLECTIONS.certificates).doc(certId).set({
            verificationCode: code,
            studentId: ctx.userId,
            courseId: quiz.courseId,
            score,
            issuedAt: nowIso
          });
          issuedCertificate = { id: certId, verificationCode: code, score, issuedAt: nowIso };
        } else {
          const existingCert = existingCertSnap.docs[0];
          const certData = existingCert.data();
          issuedCertificate = {
            id: existingCert.id,
            verificationCode: certData.verificationCode,
            score: certData.score,
            issuedAt: certData.issuedAt
          };
        }
      }
    }
    res.json({
      score,
      passed,
      passingScore: quiz.passingScore,
      correctCount,
      totalQuestions: questions.length,
      feedback,
      issuedCertificate
    });
  })
);
app.get(
  "/api/certificates/verify/:code",
  asyncHandler(async (req, res) => {
    const code = String(req.params.code || "").trim().toUpperCase();
    if (!/^NUERA-[A-F0-9]{6}-[A-F0-9]{6}$/.test(code)) {
      res.status(400).json({ valid: false, error: "Invalid verification code format." });
      return;
    }
    const certSnap = await firestore.collection(COLLECTIONS.certificates).where("verificationCode", "==", code).limit(1).get();
    if (certSnap.empty) {
      res.status(404).json({ valid: false, error: "Certificate not found." });
      return;
    }
    const cert2 = certSnap.docs[0].data();
    const [studentSnap, courseSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).doc(cert2.studentId).get(),
      firestore.collection(COLLECTIONS.courses).doc(cert2.courseId).get()
    ]);
    const student = studentSnap.data();
    const course = courseSnap.data();
    res.json({
      valid: true,
      certificate: {
        verificationCode: cert2.verificationCode,
        holderName: student?.fullName || "Verified Practitioner",
        credentialTier: student?.credentialTier || "Clinical Nutritionist",
        courseTitle: course?.title || "Clinical Course",
        track: course?.track || "Clinical Nutrition",
        ceCredits: course?.ceCredits || 0,
        score: cert2.score,
        issuedAt: cert2.issuedAt
      }
    });
  })
);
app.get(
  "/api/drive/ticket/:moduleId/:kind",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    const { moduleId, kind } = req.params;
    if (kind !== "video" && kind !== "material") {
      res.status(400).json({ error: "Invalid media kind." });
      return;
    }
    const modSnap = await firestore.collection(COLLECTIONS.modules).doc(moduleId).get();
    if (!modSnap.exists) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    const mod = modSnap.data();
    let viewerEmail = "";
    if (ctx.role === "student") {
      const [unlockSnap, studentSnap] = await Promise.all([
        firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${ctx.userId}_${moduleId}`).get(),
        firestore.collection(COLLECTIONS.students).doc(ctx.userId).get()
      ]);
      if (!unlockSnap.exists) {
        res.status(403).json({ error: "Module is locked for your account." });
        return;
      }
      const studentData = studentSnap.exists ? studentSnap.data() : void 0;
      if (!studentData || studentData.status !== "active") {
        res.status(401).json({ error: "Student account is unavailable." });
        return;
      }
      const linkedEmail = typeof studentData.email === "string" ? studentData.email.trim().toLowerCase() : "";
      if (!linkedEmail || !isValidEmail(linkedEmail)) {
        res.status(422).json({
          error: "Your NuEra student profile does not have a Gmail address linked yet. Ask your Academy Administrator to add your Gmail to watch Restricted Google Drive lessons."
        });
        return;
      }
      viewerEmail = linkedEmail;
    } else {
      viewerEmail = ctx.username.includes("@") ? ctx.username.trim().toLowerCase() : ACADEMY_OWNER_EMAIL;
    }
    const fileId = kind === "video" ? mod.driveVideoId || "" : mod.driveMaterialId || "";
    if (!fileId || !isValidDriveFileId(fileId)) {
      res.json({ mode: "interactive-clinical-stream", fileId: null, authorizedEmail: viewerEmail });
      return;
    }
    const driveTokenFresh = Boolean(activeAdminDriveAccessToken) && Date.now() - activeAdminDriveUpdatedAt < 55 * 60 * 1e3;
    if (ctx.role === "student" && driveTokenFresh && activeAdminDriveAccessToken) {
      try {
        const permRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(emailAddress,type,role)&supportsAllDrives=true`,
          {
            headers: { Authorization: `Bearer ${activeAdminDriveAccessToken}` }
          }
        );
        if (permRes.ok) {
          const permData = await permRes.json();
          const perms = Array.isArray(permData.permissions) ? permData.permissions : [];
          if (perms.length > 0) {
            const hasAccess = perms.some(
              (p) => p.type === "anyone" || p.type === "domain" || p.type === "group" || p.emailAddress && p.emailAddress.trim().toLowerCase() === viewerEmail
            );
            if (!hasAccess) {
              res.status(422).json({
                error: `Your Gmail (${viewerEmail}) is enabled in NuEra, but it is not yet in this Google Drive file's sharing list. Ask your Academy Administrator to click "Sync Drive Sharing" in Students & Unlocks.`
              });
              return;
            }
          }
        }
      } catch {
      }
    }
    res.json({
      mode: "drive-embed-fallback",
      previewUrl: `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview?authuser=${encodeURIComponent(viewerEmail)}`,
      fileId,
      mimeType: mod.driveMaterialMime || (kind === "video" ? "video/mp4" : "application/pdf"),
      authorizedEmail: viewerEmail
    });
  })
);
app.get(
  "/api/forum/posts",
  requireAuth,
  asyncHandler(async (_req, res) => {
    const [postsSnap, repliesSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.forumPosts).orderBy("createdAt", "desc").limit(60).get(),
      firestore.collection(COLLECTIONS.forumReplies).orderBy("createdAt", "asc").limit(300).get()
    ]);
    const replies = repliesSnap.docs.map((rDoc) => ({
      ...rDoc.data(),
      id: rDoc.id
    }));
    const posts = postsSnap.docs.map((pDoc) => ({
      ...pDoc.data(),
      id: pDoc.id
    })).sort((a, b) => {
      const pinDiff = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
      if (pinDiff !== 0) return pinDiff;
      return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    });
    res.json({
      posts: posts.map((p) => ({
        id: p.id,
        authorId: p.authorId,
        authorName: p.authorName,
        authorRole: p.authorRole,
        authorCredential: p.authorCredential,
        category: p.category,
        title: p.title,
        body: p.body,
        isPinned: Boolean(p.isPinned),
        createdAt: p.createdAt,
        replies: replies.filter((r) => r.postId === p.id).map((r) => ({
          id: r.id,
          postId: r.postId,
          authorId: r.authorId,
          authorName: r.authorName,
          authorRole: r.authorRole,
          authorCredential: r.authorCredential,
          body: r.body,
          createdAt: r.createdAt
        }))
      }))
    });
  })
);
app.post(
  "/api/forum/posts",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    const { category, title, body, isPinned } = req.body ?? {};
    if (typeof title !== "string" || typeof body !== "string" || title.trim().length < 4 || body.trim().length < 8) {
      res.status(400).json({ error: "Post title and detailed clinical question or insight are required." });
      return;
    }
    const allowedCategories = ["Clinical Case Study", "Evidence & Research", "Dietary Protocols", "Certification Q&A"];
    const safeCat = allowedCategories.includes(category) ? category : "Clinical Case Study";
    const pinned = ctx.role === "admin" && isPinned === true;
    const id = `post_${crypto3.randomUUID().slice(0, 10)}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await firestore.collection(COLLECTIONS.forumPosts).doc(id).set({
      authorId: ctx.userId,
      authorName: ctx.fullName,
      authorRole: ctx.role,
      authorCredential: ctx.credentialTier,
      category: safeCat,
      title: title.trim().slice(0, 160),
      body: body.trim().slice(0, 3e3),
      isPinned: pinned,
      createdAt: nowIso
    });
    res.status(201).json({ id });
  })
);
app.post(
  "/api/forum/posts/:postId/replies",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    const { postId } = req.params;
    const { body } = req.body ?? {};
    if (typeof body !== "string" || body.trim().length < 2) {
      res.status(400).json({ error: "Reply text is required." });
      return;
    }
    const postSnap = await firestore.collection(COLLECTIONS.forumPosts).doc(postId).get();
    if (!postSnap.exists) {
      res.status(404).json({ error: "Discussion thread not found." });
      return;
    }
    const id = `rep_${crypto3.randomUUID().slice(0, 10)}`;
    await firestore.collection(COLLECTIONS.forumReplies).doc(id).set({
      postId,
      authorId: ctx.userId,
      authorName: ctx.fullName,
      authorRole: ctx.role,
      authorCredential: ctx.credentialTier,
      body: body.trim().slice(0, 2e3),
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    res.status(201).json({ id });
  })
);
app.delete(
  "/api/forum/posts/:postId",
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx;
    const { postId } = req.params;
    const postRef = firestore.collection(COLLECTIONS.forumPosts).doc(postId);
    const postSnap = await postRef.get();
    if (!postSnap.exists) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const post = postSnap.data();
    if (ctx.role !== "admin" && post.authorId !== ctx.userId) {
      res.status(403).json({ error: "You may only delete your own forum posts." });
      return;
    }
    await postRef.delete();
    await deleteCollectionMatches(COLLECTIONS.forumReplies, "postId", postId);
    res.json({ ok: true });
  })
);
app.use("/api", (err, _req, res, _next) => {
  console.error("API error:", err);
  if (isFirestoreCredentialError(err)) {
    res.status(503).json({
      error: "Firebase Admin credentials are missing or invalid on this server. Set FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY) in your hosting environment variables."
    });
    return;
  }
  if (isFirestorePermissionError(err)) {
    res.status(503).json({
      error: "Firestore access denied for the server service account. Grant Cloud Datastore User to the service account in Google Cloud IAM."
    });
    return;
  }
  res.status(500).json({ error: "Database or server error occurred." });
});
var app_default = app;

// server/vercel-entry.ts
var vercel_entry_default = app_default;
export {
  vercel_entry_default as default
};
