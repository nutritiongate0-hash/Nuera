import { COLLECTIONS, firestore, type CertificateConfig } from './db.ts';

let seedComplete = false;
let seedInFlight: Promise<void> | null = null;

export async function seedInitialCurriculum(): Promise<void> {
  if (seedComplete) return;
  if (seedInFlight) return seedInFlight;

  seedInFlight = (async () => {
    const existingSnap = await firestore.collection(COLLECTIONS.courses).limit(1).get();
    if (!existingSnap.empty) {
      seedComplete = true;
      return;
    }

    const now = new Date().toISOString();

    const course1Cert: CertificateConfig = {
      title: 'Certificate of Clinical Mastery',
      subtitle: 'Evidence-Based Medical Nutrition Therapy',
      signatoryName: 'Dr. Nadia Al-Mansoor, PhD, RD',
      signatoryTitle: 'Clinical Curriculum Director · NuEra Academy',
      accreditationCode: 'CDR-CEU-2026-MNT40',
      accentColor: '#007B8A',
      sealText: 'NUERA BOARD CERTIFIED',
      templateStyle: 'clinical-classic',
    };

    const course2Cert: CertificateConfig = {
      title: 'Specialist Credential in Metabolic Nutrition',
      subtitle: 'Sports Bioenergetics & Micronutrient Periodization',
      signatoryName: 'Dr. Nadia Al-Mansoor, PhD, RD',
      signatoryTitle: 'Clinical Curriculum Director · NuEra Academy',
      accreditationCode: 'ISSN-CEU-2026-SMN18',
      accentColor: '#1B0684',
      sealText: 'METABOLIC SPECIALIST',
      templateStyle: 'modern-ribbon',
    };

    const batch = firestore.batch();

    batch.set(firestore.collection(COLLECTIONS.courses).doc('course_mnt_cardiometabolic'), {
      title: 'Cardiometabolic Medical Nutrition Therapy',
      track: 'Clinical & Medical Nutrition',
      description:
        'Comprehensive clinical protocols for insulin resistance, dyslipidemia, hypertension, and renal-protective dietary interventions grounded in randomized controlled trials.',
      ceCredits: 12.5,
      coverImage: '/src/assets/images/course_medical_nutrition_1796445110340.jpg',
      certificateConfig: course1Cert,
      isPublished: true,
      createdAt: now,
    });

    batch.set(firestore.collection(COLLECTIONS.courses).doc('course_sports_bioenergetics'), {
      title: 'Sports Bioenergetics & Precision Hydration',
      track: 'Sports & Metabolic Performance',
      description:
        'Quantitative energy availability modeling, carbohydrate periodization, electrolyte sweat-rate calculations, and recovery nutrition for endurance and strength athletes.',
      ceCredits: 8.0,
      coverImage: '/src/assets/images/course_sports_metabolic_1796445110558.jpg',
      certificateConfig: course2Cert,
      isPublished: true,
      createdAt: now,
    });

    const modulesSeed = [
      {
        id: 'mod_mnt_1',
        courseId: 'course_mnt_cardiometabolic',
        orderIndex: 1,
        title: 'Glycemic Variability & Continuous Glucose Biomarkers',
        summary:
          'Interpreting ambulatory glucose profiles (AGP), postprandial excursions, and fiber-first meal sequencing in Type 2 diabetes and prediabetes.',
        evidenceNotes:
          'Primary Evidence: ADA Standards of Care in Diabetes (2026), Section 5; Shukla et al., BMJ Open Diabetes Research & Care (meal-order glycemic blunting RCT, n=16, 28.6% iAUC reduction).',
        durationMinutes: 34,
      },
      {
        id: 'mod_mnt_2',
        courseId: 'course_mnt_cardiometabolic',
        orderIndex: 2,
        title: 'Atherogenic Lipoproteins, ApoB & Portfolio Dietary Patterns',
        summary:
          'Targeting non-HDL-C and ApoB reduction via viscous soluble fiber, phytosterols, and monounsaturated fatty acid substitution.',
        evidenceNotes:
          'Primary Evidence: PREDIMED-Plus 6-year cardiovascular outcomes; Jenkins et al., JAMA Portfolio Diet RCT (28.6% LDL-C reduction comparable to first-generation statin monotherapy).',
        durationMinutes: 42,
      },
      {
        id: 'mod_mnt_3',
        courseId: 'course_mnt_cardiometabolic',
        orderIndex: 3,
        title: 'Renal-Protective Protein Prescription in CKD Stages 3–4',
        summary:
          'Balancing adequate nitrogen balance with glomerular hyperfiltration protection, plant-dominant low-protein diets (PLADO), and potassium-phosphorus bioaccessibility.',
        evidenceNotes:
          'Primary Evidence: KDOQI Clinical Practice Guideline for Nutrition in CKD (2024 Update); Kalantar-Zadeh et al., PLADO framework on inorganic vs. organic phosphorus bioavailability.',
        durationMinutes: 38,
      },
      {
        id: 'mod_sports_1',
        courseId: 'course_sports_bioenergetics',
        orderIndex: 1,
        title: 'RED-S Diagnosis & Low Energy Availability Thresholds',
        summary:
          'Calculating Energy Availability (EA = [EI - EEE] / FFM) and screening endocrine, bone mineral density, and hematological biomarkers in clinical sports practice.',
        evidenceNotes:
          'Primary Evidence: IOC Consensus Statement on Relative Energy Deficiency in Sport (REDs, Br J Sports Med); Mountjoy et al., <30 kcal/kg FFM/day threshold dynamics.',
        durationMinutes: 30,
      },
      {
        id: 'mod_sports_2',
        courseId: 'course_sports_bioenergetics',
        orderIndex: 2,
        title: 'Dual-Transporter Carbohydrate Oxidation & Sweat Sodium',
        summary:
          'Optimizing SGLT1 + GLUT5 exogenous carbohydrate ratios (1:0.8 maltodextrin-to-fructose) up to 90–120 g/hr alongside individualized sodium replacement.',
        evidenceNotes:
          'Primary Evidence: Jeukendrup AE, Sports Medicine; Rowlands et al., 1:0.8 glucose-fructose co-ingestion oxidation efficiency and GI tolerance trials.',
        durationMinutes: 36,
      },
    ];

    for (const mod of modulesSeed) {
      batch.set(firestore.collection(COLLECTIONS.modules).doc(mod.id), {
        courseId: mod.courseId,
        orderIndex: mod.orderIndex,
        title: mod.title,
        summary: mod.summary,
        evidenceNotes: mod.evidenceNotes,
        driveVideoId: '',
        driveVideoName: '',
        driveMaterialId: '',
        driveMaterialName: '',
        driveMaterialMime: '',
        durationMinutes: mod.durationMinutes,
      });
    }

    const quizzesSeed = [
      {
        id: 'quiz_mnt_1',
        courseId: 'course_mnt_cardiometabolic',
        moduleId: 'mod_mnt_1',
        isFinalExam: false,
        title: 'Module 1 Checkpoint: Glycemic Biomarkers',
        passingScore: 80,
        questions: [
          {
            id: 'q1',
            prompt:
              'Which meal-sequencing order produces the lowest postprandial glucose iAUC in adults with Type 2 diabetes?',
            options: [
              'Refined carbohydrate first, followed by vegetables and protein 15 minutes later',
              'Non-starchy vegetables and lean protein consumed prior to carbohydrate intake',
              'Simple fruit juice appetizer prior to mixed lipid-protein intake',
              'Liquid carbohydrate supplement blended with protein',
            ],
            correctIndex: 1,
            rationale:
              'Consuming non-starchy fiber and protein first delays gastric emptying and stimulates GLP-1 secretion, blunting postprandial glucose excursions by up to 28–37%.',
          },
          {
            id: 'q2',
            prompt:
              'What Time in Range (TIR, 70–180 mg/dL) target is recommended for most non-pregnant adults with Type 2 diabetes on CGM?',
            options: ['> 50% of readings', '> 70% of readings', '> 95% of readings', '> 40% of readings'],
            correctIndex: 1,
            rationale:
              'International consensus guidelines specify >70% Time in Range (70–180 mg/dL) with <4% below 70 mg/dL.',
          },
        ],
      },
      {
        id: 'quiz_mnt_final',
        courseId: 'course_mnt_cardiometabolic',
        moduleId: null,
        isFinalExam: true,
        title: 'Final Board Certification Exam: Cardiometabolic MNT',
        passingScore: 80,
        questions: [
          {
            id: 'fq1',
            prompt: 'Which dietary portfolio combination has demonstrated ~28% LDL-C reduction in controlled clinical trials?',
            options: [
              'Viscous soluble fiber, plant sterols, soy/legume protein, and tree nuts',
              'Ketogenic butter coffee paired with zero-fiber carnivore intake',
              'High-dose niacin monotherapy without dietary lipid modification',
              'Eliminating all dietary cholesterol while maintaining 18% kcal saturated fat',
            ],
            correctIndex: 0,
            rationale:
              'The Portfolio Diet combines four cholesterol-lowering food components that act additively across bile acid binding, micellar competition, and hepatic LDL receptor upregulation.',
          },
          {
            id: 'fq2',
            prompt:
              'Why does inorganic phosphate in processed foods pose a greater hyperphosphatemia risk in CKD than plant-derived phytate phosphorus?',
            options: [
              'Inorganic phosphate salts have ~90–100% intestinal absorption versus ~20–40% for phytate-bound plant phosphorus',
              'Plant phosphorus is excreted exclusively via biliary pathways',
              'Inorganic phosphate increases calcitriol synthesis in Stage 4 CKD',
              'Phytate phosphorus binds directly to serum albumin',
            ],
            correctIndex: 0,
            rationale:
              'Humans lack endogenous phytase, limiting plant phosphorus bioavailability to roughly 20–40%, whereas inorganic phosphate additives are nearly 100% absorbed.',
          },
          {
            id: 'fq3',
            prompt:
              'Which apolipoprotein directly reflects the total number of circulating atherogenic lipoprotein particles (LDL, VLDL, IDL, Lp(a))?',
            options: ['ApoA-I', 'ApoB-100', 'ApoE2', 'Chylomicron ApoB-48 only'],
            correctIndex: 1,
            rationale:
              'Every atherogenic particle carries exactly one molecule of ApoB, making plasma ApoB concentration the most accurate particle-count marker.',
          },
        ],
      },
      {
        id: 'quiz_sports_1',
        courseId: 'course_sports_bioenergetics',
        moduleId: 'mod_sports_1',
        isFinalExam: false,
        title: 'Module 1 Checkpoint: Energy Availability',
        passingScore: 80,
        questions: [
          {
            id: 'sq1',
            prompt: 'How is Energy Availability (EA) formally calculated in clinical sports nutrition?',
            options: [
              '(Energy Intake - Exercise Energy Expenditure) / Fat-Free Mass (kg)',
              '(Energy Intake - Basal Metabolic Rate) / Total Body Weight (kg)',
              'Total Daily Energy Expenditure / Lean Body Mass (%)',
              '(Carbohydrate Intake × 4) / Fat Mass (kg)',
            ],
            correctIndex: 0,
            rationale:
              'EA expresses the dietary energy remaining after exercise cost per kilogram of metabolically active Fat-Free Mass.',
          },
          {
            id: 'sq2',
            prompt:
              'For endurance efforts exceeding 2.5 hours, which glucose-to-fructose transporter ratio maximizes exogenous carbohydrate oxidation while minimizing GI distress?',
            options: [
              '1:0.8 glucose/maltodextrin to fructose',
              '1:3 glucose to galactose',
              '100% fructose solution',
              '1:2 sucrose to lactose',
            ],
            correctIndex: 0,
            rationale:
              'Combining SGLT1 (glucose) and GLUT5 (fructose) at a 1:0.8 ratio bypasses intestinal transporter saturation and enables 90+ g/hr oxidation.',
          },
        ],
      },
      {
        id: 'quiz_sports_final',
        courseId: 'course_sports_bioenergetics',
        moduleId: null,
        isFinalExam: true,
        title: 'Final Exam: Sports Bioenergetics & Precision Hydration',
        passingScore: 80,
        questions: [
          {
            id: 'sfq1',
            prompt:
              'An athlete consumes 2,400 kcal, expends 900 kcal during training, and has 50 kg of Fat-Free Mass. What is their Energy Availability?',
            options: ['30 kcal/kg FFM/day', '48 kcal/kg FFM/day', '18 kcal/kg FFM/day', '38 kcal/kg FFM/day'],
            correctIndex: 0,
            rationale:
              '(2,400 - 900) / 50 = 1,500 / 50 = 30 kcal/kg FFM/day—right at the clinical threshold requiring close RED-S monitoring.',
          },
          {
            id: 'sfq2',
            prompt: 'Which electrolyte exhibits the widest inter-individual variation in human sweat (200 to 2,000+ mg/L)?',
            options: ['Potassium', 'Sodium', 'Magnesium', 'Calcium'],
            correctIndex: 1,
            rationale:
              'Sweat sodium concentration varies nearly 10-fold between athletes due to CFTR channel reabsorption differences, requiring individualized sweat testing.',
          },
        ],
      },
    ];

    for (const q of quizzesSeed) {
      batch.set(firestore.collection(COLLECTIONS.quizzes).doc(q.id), {
        courseId: q.courseId,
        moduleId: q.moduleId,
        isFinalExam: q.isFinalExam,
        title: q.title,
        passingScore: q.passingScore,
        questions: q.questions,
      });
    }

    batch.set(firestore.collection(COLLECTIONS.forumPosts).doc('post_welcome_1'), {
      authorId: 'admin_1',
      authorName: 'Dr. Nadia Al-Mansoor',
      authorRole: 'admin',
      authorCredential: 'PhD, RD · Clinical Faculty',
      category: 'Evidence & Research',
      title: 'Welcome to the NuEra Clinical Peer Forum: Case Study Guidelines',
      body: 'Use this peer forum to discuss de-identified patient nutrition interventions, critique newly published randomized trials, and coordinate study groups ahead of your board certification exams. Always omit patient-identifying details when sharing clinical labs.',
      isPinned: true,
      createdAt: now,
    });

    batch.set(firestore.collection(COLLECTIONS.forumPosts).doc('post_case_2'), {
      authorId: 'admin_1',
      authorName: 'Dr. Nadia Al-Mansoor',
      authorRole: 'admin',
      authorCredential: 'PhD, RD · Clinical Faculty',
      category: 'Clinical Case Study',
      title: 'Case Discussion: Managing Elevated ApoB (128 mg/dL) with Statin Intolerance',
      body: 'A 54-year-old male presents with ApoB 128 mg/dL, HbA1c 5.9%, and mild myalgia on low-dose rosuvastatin. How are you layering soluble psyllium, plant sterol esters, and EPA-rich marine lipids alongside Portfolio Diet swaps in outpatient practice?',
      isPinned: false,
      createdAt: now,
    });

    await batch.commit();
    seedComplete = true;
  })().finally(() => {
    seedInFlight = null;
  });

  return seedInFlight;
}
