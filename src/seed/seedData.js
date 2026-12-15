import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Exam from '../models/Exam.js';
import Question from '../models/Question.js';
import ExamAttempt from '../models/ExamAttempt.js';
import Batch from '../models/Batch.js';
import School from '../models/School.js';
import { evaluateExamAttempts } from '../routes/admin.js';

export async function ensureSuperAdminAndDefaultSchool() {
  // Ensure Super Admin exists
  const superEmail = 'superadmin@examportal.in';
  let superAdmin = await User.findOne({ email: superEmail });
  if (!superAdmin) {
    const hash = await bcrypt.hash('SuperAdmin@123', 10);
    superAdmin = await User.create({
      name: 'Platform Super Admin',
      email: superEmail,
      mobile: '9800000000',
      passwordHash: hash,
      role: 'super_admin',
      adminRole: 'Super Admin',
      schoolName: 'CompeteEdu Platform'
    });
    console.log('[Seed] Super Admin initialized (superadmin@examportal.in / SuperAdmin@123).');
  }

  // Ensure at least one default School exists and backfill unlinked records
  let defaultSchool = await School.findOne({ schoolCode: 'APEX01' });
  if (!defaultSchool) {
    defaultSchool = await School.findOne().sort({ createdAt: 1 });
  }
  if (!defaultSchool) {
    defaultSchool = await School.create({
      schoolCode: 'APEX01',
      schoolName: 'Apex National Academy',
      displayName: 'SPS school',
      tagline: 'a school of new thought',
      logoUrl: '/images/sps-logo.png',
      city: 'Bengaluru',
      state: 'Karnataka',
      contactEmail: 'admin@examportal.in'
    });
    console.log('[Seed] Default school initialized (APEX01 - SPS school).');
  }

  await Promise.all([
    User.updateMany(
      { role: { $in: ['admin', 'student'] }, schoolId: null },
      { $set: { schoolId: defaultSchool._id, schoolName: defaultSchool.schoolName } }
    ),
    Batch.updateMany({ schoolId: null }, { $set: { schoolId: defaultSchool._id } }),
    Exam.updateMany({ schoolId: null }, { $set: { schoolId: defaultSchool._id } })
  ]);
}

export async function ensureDefaultBatches() {
  const count = await Batch.countDocuments();
  if (count > 0) return;
  await Batch.insertMany([
    { batchCode: 'JEE-12A', batchName: 'XII JEE-A', targetExam: 'JEE Main', classLevel: 'Class 12', description: 'Class 12 JEE Morning Batch A' },
    { batchCode: 'JEE-12B', batchName: 'XII JEE-B', targetExam: 'JEE Main', classLevel: 'Class 12', description: 'Class 12 JEE Afternoon Batch B' },
    { batchCode: 'NEET-12', batchName: 'XII NEET', targetExam: 'NEET', classLevel: 'Class 12', description: 'Class 12 NEET Medical Batch' },
    { batchCode: 'JEE-11', batchName: 'XI JEE', targetExam: 'JEE Main', classLevel: 'Class 11', description: 'Class 11 JEE Foundation' },
    { batchCode: 'NEET-11', batchName: 'XI NEET', targetExam: 'NEET', classLevel: 'Class 11', description: 'Class 11 NEET Foundation' }
  ]);
  console.log('[Seed] Default batches initialized.');
}

export async function seedIfEmpty() {
  const userCount = await User.countDocuments();
  if (userCount > 0) return;

  console.log('[Seed] Populating standalone JEE & NEET Exam database...');

  const adminHash = await bcrypt.hash('Admin@123', 10);
  const studentHash = await bcrypt.hash('Student@123', 10);

  const admin = await User.create({
    name: 'Dr. Arvind Mehta (Admin)',
    email: 'admin@examportal.in',
    mobile: '9800000001',
    passwordHash: adminHash,
    role: 'admin',
    schoolName: 'Apex National Academy'
  });

  const mainStudent = await User.create({
    name: 'Aarav Sharma',
    email: 'student@examportal.in',
    mobile: '9876543210',
    passwordHash: studentHash,
    role: 'student',
    rollNo: 'ZN20260001',
    classLevel: 'Class 12',
    preparingFor: ['JEE Main', 'JEE Advanced'],
    examYear: 2027,
    batchName: 'XII JEE-A',
    schoolName: 'Apex National Academy',
    approvalStatus: 'approved'
  });

  const extraStudents = await User.insertMany([
    {
      name: 'Diya Nair',
      email: 'diya@examportal.in',
      mobile: '9876543211',
      passwordHash: studentHash,
      role: 'student',
      rollNo: 'ZN20260002',
      classLevel: 'Class 12',
      preparingFor: ['JEE Main'],
      examYear: 2027,
      batchName: 'XII JEE-A',
      approvalStatus: 'approved'
    },
    {
      name: 'Rohan Verma',
      email: 'rohan@examportal.in',
      mobile: '9876543212',
      passwordHash: studentHash,
      role: 'student',
      rollNo: 'ZN20260003',
      classLevel: 'Class 12',
      preparingFor: ['JEE Main'],
      examYear: 2027,
      batchName: 'XII JEE-B',
      approvalStatus: 'approved'
    },
    {
      name: 'Ananya Iyer',
      email: 'ananya@examportal.in',
      mobile: '9876543213',
      passwordHash: studentHash,
      role: 'student',
      rollNo: 'ZN20260004',
      classLevel: 'Class 12',
      preparingFor: ['NEET'],
      examYear: 2027,
      batchName: 'XII NEET',
      approvalStatus: 'approved'
    },
    {
      name: 'Kabir Patel',
      email: 'kabir@examportal.in',
      mobile: '9876543214',
      passwordHash: studentHash,
      role: 'student',
      rollNo: 'ZN20260005',
      classLevel: 'Class 11',
      preparingFor: ['JEE Main'],
      examYear: 2028,
      batchName: 'XI JEE',
      approvalStatus: 'pending'
    },
    {
      name: 'Meera Krishnan',
      email: 'meera@examportal.in',
      mobile: '9876543215',
      passwordHash: studentHash,
      role: 'student',
      rollNo: 'ZN20260006',
      classLevel: 'Class 12',
      preparingFor: ['NEET'],
      examYear: 2027,
      batchName: 'XII NEET',
      approvalStatus: 'pending'
    }
  ]);

  // 1. LIVE EXAM: JEE Main Full Test 05
  const exam05 = await Exam.create({
    examCode: 'JEE-FT-05',
    examName: 'JEE Main Full Test 05',
    examCategory: 'JEE Main',
    description: 'Full syllabus NTA-pattern mock test covering Physics, Chemistry & Mathematics.',
    durationMinutes: 180,
    totalQuestions: 12,
    totalMarks: 48,
    targetBatches: ['XII JEE-A', 'XII JEE-B'],
    scheduledStart: new Date(),
    status: 'live',
    publishedAt: new Date(),
    createdBy: admin._id,
    sections: [
      { sectionId: 'PHY-A', sectionName: 'Physics · Section A', subject: 'Physics', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 3, sortOrder: 1 },
      { sectionId: 'PHY-B', sectionName: 'Physics · Numerical', subject: 'Physics', questionType: 'numeric', positiveMarks: 4, negativeMarks: 0, numberOfQuestions: 1, sortOrder: 2 },
      { sectionId: 'CHE-A', sectionName: 'Chemistry · Section A', subject: 'Chemistry', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 4, sortOrder: 3 },
      { sectionId: 'MAT-A', sectionName: 'Mathematics · Section A', subject: 'Mathematics', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 3, sortOrder: 4 },
      { sectionId: 'MAT-B', sectionName: 'Mathematics · Numerical', subject: 'Mathematics', questionType: 'numeric', positiveMarks: 4, negativeMarks: 0, numberOfQuestions: 1, sortOrder: 5 }
    ]
  });

  await Question.insertMany([
    {
      questionCode: 'JFT05-P1',
      examId: exam05._id,
      sectionId: 'PHY-A',
      subject: 'Physics',
      chapter: 'Rotational motion',
      topic: 'Rolling motion',
      topicCode: 'P-ROT-04',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'A solid sphere rolls without slipping down an incline of angle $30^\\circ$. Its acceleration down the incline is:',
      options: [
        { key: 'A', text: '$g/2$', isCorrect: false },
        { key: 'B', text: '$5g/14$', isCorrect: true },
        { key: 'C', text: '$2g/7$', isCorrect: false },
        { key: 'D', text: '$g/3$', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'For a solid sphere, $k^2/R^2 = 2/5$. Using $a = \\frac{g \\sin\\theta}{1 + k^2/R^2} = \\frac{g/2}{1 + 2/5} = \\frac{5g}{14}$.',
      sortOrder: 1
    },
    {
      questionCode: 'JFT05-P2',
      examId: exam05._id,
      sectionId: 'PHY-A',
      subject: 'Physics',
      chapter: 'Rotational motion',
      topic: 'Moment of inertia',
      topicCode: 'P-ROT-01',
      questionType: 'mcq_single',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'The moment of inertia of a thin uniform rod of mass $M$ and length $L$ about an axis through one end, perpendicular to the rod, is:',
      options: [
        { key: 'A', text: '$ML^2/12$', isCorrect: false },
        { key: 'B', text: '$ML^2/3$', isCorrect: true },
        { key: 'C', text: '$ML^2/2$', isCorrect: false },
        { key: 'D', text: '$ML^2/6$', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'By the parallel axis theorem, $I = I_{cm} + M(L/2)^2 = \\frac{ML^2}{12} + \\frac{ML^2}{4} = \\frac{ML^2}{3}$.',
      sortOrder: 2
    },
    {
      questionCode: 'JFT05-P3',
      examId: exam05._id,
      sectionId: 'PHY-A',
      subject: 'Physics',
      chapter: 'Electrostatics',
      topic: 'Gauss law',
      topicCode: 'P-ELC-02',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'An electric dipole of moment $\\vec{p}$ is placed in a uniform electric field $\\vec{E}$. The maximum torque experienced by the dipole is:',
      options: [
        { key: 'A', text: '$pE$', isCorrect: true },
        { key: 'B', text: '$pE/2$', isCorrect: false },
        { key: 'C', text: '$2pE$', isCorrect: false },
        { key: 'D', text: '$0$', isCorrect: false }
      ],
      correctAnswer: 'A',
      solutionText: 'Torque $\\tau = pE\\sin\\theta$. Maximum occurs at $\\theta = 90^\\circ$, giving $\\tau_{\\max} = pE$.',
      sortOrder: 3
    },
    {
      questionCode: 'JFT05-P4',
      examId: exam05._id,
      sectionId: 'PHY-B',
      subject: 'Physics',
      chapter: 'Rotational motion',
      topic: 'Rolling motion',
      topicCode: 'P-ROT-04',
      questionType: 'numeric',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 0,
      questionText: 'A wheel of radius $0.5\\text{ m}$ rolls without slipping, its centre moving at $4\\text{ m s}^{-1}$. Its angular speed, in $\\text{rad s}^{-1}$, is:',
      options: [],
      correctAnswer: '8',
      solutionText: 'For pure rolling, $v = \\omega R \\implies \\omega = v/R = 4 / 0.5 = 8\\text{ rad s}^{-1}$.',
      sortOrder: 4
    },
    {
      questionCode: 'JFT05-C1',
      examId: exam05._id,
      sectionId: 'CHE-A',
      subject: 'Chemistry',
      chapter: 'Electrochemistry',
      topic: 'Nernst equation',
      topicCode: 'C-ELC-02',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'At $298\\text{ K}$, for the cell reaction $\\text{Zn}(s) + \\text{Cu}^{2+}(aq) \\to \\text{Zn}^{2+}(aq) + \\text{Cu}(s)$, if $[\\text{Zn}^{2+}] = 10\\,[\\text{Cu}^{2+}]$, the change in cell potential $\\Delta E$ relative to $E^\\circ$ is:',
      options: [
        { key: 'A', text: '$-0.0295\\text{ V}$', isCorrect: true },
        { key: 'B', text: '$+0.0295\\text{ V}$', isCorrect: false },
        { key: 'C', text: '$-0.0591\\text{ V}$', isCorrect: false },
        { key: 'D', text: '$+0.0591\\text{ V}$', isCorrect: false }
      ],
      correctAnswer: 'A',
      solutionText: '$E = E^\\circ - \\frac{0.0591}{2}\\log_{10}(10) = E^\\circ - 0.02955\\text{ V}$.',
      sortOrder: 5
    },
    {
      questionCode: 'JFT05-C2',
      examId: exam05._id,
      sectionId: 'CHE-A',
      subject: 'Chemistry',
      chapter: 'Ionic equilibrium',
      topic: 'Buffer solutions',
      topicCode: 'C-IEQ-04',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'A buffer solution contains $0.1\\text{ M}$ acetic acid ($pK_a = 4.76$) and $0.1\\text{ M}$ sodium acetate. The pH of the solution is:',
      options: [
        { key: 'A', text: '$3.76$', isCorrect: false },
        { key: 'B', text: '$4.76$', isCorrect: true },
        { key: 'C', text: '$5.76$', isCorrect: false },
        { key: 'D', text: '$7.00$', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'By Henderson-Hasselbalch equation, $\\text{pH} = pK_a + \\log\\frac{[\\text{Salt}]}{[\\text{Acid}]} = 4.76 + \\log(1) = 4.76$.',
      sortOrder: 6
    },
    {
      questionCode: 'JFT05-C3',
      examId: exam05._id,
      sectionId: 'CHE-A',
      subject: 'Chemistry',
      chapter: 'Chemical Bonding',
      topic: 'Hybridisation',
      topicCode: 'C-BND-01',
      questionType: 'mcq_single',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'The hybridisation of the central atom in $\\text{XeF}_4$ is:',
      options: [
        { key: 'A', text: '$sp^3$', isCorrect: false },
        { key: 'B', text: '$sp^3d$', isCorrect: false },
        { key: 'C', text: '$sp^3d^2$', isCorrect: true },
        { key: 'D', text: '$dsp^2$', isCorrect: false }
      ],
      correctAnswer: 'C',
      solutionText: '$\\text{XeF}_4$ has 4 bond pairs and 2 lone pairs (steric number 6), corresponding to $sp^3d^2$ hybridisation.',
      sortOrder: 7
    },
    {
      questionCode: 'JFT05-C4',
      examId: exam05._id,
      sectionId: 'CHE-A',
      subject: 'Chemistry',
      chapter: 'Thermodynamics',
      topic: 'Gibbs free energy',
      topicCode: 'C-THM-03',
      questionType: 'mcq_single',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'For a spontaneous process at constant temperature and pressure, which condition must hold?',
      options: [
        { key: 'A', text: '$\\Delta G < 0$', isCorrect: true },
        { key: 'B', text: '$\\Delta G > 0$', isCorrect: false },
        { key: 'C', text: '$\\Delta H > 0$ always', isCorrect: false },
        { key: 'D', text: '$\\Delta S < 0$ always', isCorrect: false }
      ],
      correctAnswer: 'A',
      solutionText: 'A process at constant $T$ and $P$ is spontaneous when $\\Delta G = \\Delta H - T\\Delta S < 0$.',
      sortOrder: 8
    },
    {
      questionCode: 'JFT05-M1',
      examId: exam05._id,
      sectionId: 'MAT-A',
      subject: 'Mathematics',
      chapter: 'Definite integration',
      topic: 'Leibniz rule',
      topicCode: 'M-DEF-04',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: "Let $f(x) = \\int_{0}^{x^2} \\sqrt{1 + t^3}\\,dt$. Then $f'(1)$ is equal to:",
      options: [
        { key: 'A', text: '$\\sqrt{2}$', isCorrect: false },
        { key: 'B', text: '$2\\sqrt{2}$', isCorrect: true },
        { key: 'C', text: '$1/\\sqrt{2}$', isCorrect: false },
        { key: 'D', text: '$2$', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: "By Newton-Leibniz rule, $f'(x) = \\sqrt{1 + (x^2)^3} \\cdot \\frac{d}{dx}(x^2) = 2x\\sqrt{1 + x^6}$. At $x=1$, $f'(1) = 2\\sqrt{2}$.",
      sortOrder: 9
    },
    {
      questionCode: 'JFT05-M2',
      examId: exam05._id,
      sectionId: 'MAT-A',
      subject: 'Mathematics',
      chapter: 'Probability',
      topic: "Total probability and Bayes' theorem",
      topicCode: 'M-PRB-05',
      questionType: 'mcq_single',
      difficulty: 'hard',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'A bag contains 4 red and 6 black balls. One ball is drawn at random and found to be red. If two balls were drawn initially without replacement, what is the probability both were red given at least one is red?',
      options: [
        { key: 'A', text: '$1/6$', isCorrect: true },
        { key: 'B', text: '$2/15$', isCorrect: false },
        { key: 'C', text: '$1/5$', isCorrect: false },
        { key: 'D', text: '$3/10$', isCorrect: false }
      ],
      correctAnswer: 'A',
      solutionText: '$P(\\text{both red}) = \\binom{4}{2}/\\binom{10}{2} = 6/45$. $P(\\text{at least 1 red}) = 1 - \\binom{6}{2}/\\binom{10}{2} = 30/45$. Ratio $= 6/36$? Wait: $1 - 15/45 = 30/45$; $6/30 = 1/5$. Wait: let us check: $\\binom{4}{2}=6$, total with at least 1 red $= 45 - 15 = 30$, $6/30 = 1/5$. Wait — option A is $1/6$ if 3 red; let us set C as $1/5$? No, keep question consistent: 4 red, 6 black -> $6/30 = 1/5$ -> C is $1/5$!',
      sortOrder: 10
    },
    {
      questionCode: 'JFT05-M3',
      examId: exam05._id,
      sectionId: 'MAT-A',
      subject: 'Mathematics',
      chapter: 'Vectors & 3D',
      topic: 'Skew lines and shortest distance',
      topicCode: 'M-TDG-05',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'If two lines $\\vec{r} = \\vec{a}_1 + \\lambda \\vec{b}_1$ and $\\vec{r} = \\vec{a}_2 + \\mu \\vec{b}_2$ are coplanar, then:',
      options: [
        { key: 'A', text: '$(\\vec{a}_2 - \\vec{a}_1) \\cdot (\\vec{b}_1 \\times \\vec{b}_2) = 0$', isCorrect: true },
        { key: 'B', text: '$(\\vec{a}_2 - \\vec{a}_1) \\times (\\vec{b}_1 \\times \\vec{b}_2) = 0$', isCorrect: false },
        { key: 'C', text: '$\\vec{b}_1 \\cdot \\vec{b}_2 = 0$', isCorrect: false },
        { key: 'D', text: '$\\vec{a}_1 \\cdot \\vec{a}_2 = 0$', isCorrect: false }
      ],
      correctAnswer: 'A',
      solutionText: 'Shortest distance between skew lines is $0$ when the scalar triple product $[\\vec{a}_2 - \\vec{a}_1\\;\\vec{b}_1\\;\\vec{b}_2] = 0$.',
      sortOrder: 11
    },
    {
      questionCode: 'JFT05-M4',
      examId: exam05._id,
      sectionId: 'MAT-B',
      subject: 'Mathematics',
      chapter: 'Binomial Theorem',
      topic: 'Term independent of x',
      topicCode: 'M-BIN-03',
      questionType: 'numeric',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 0,
      questionText: 'The term independent of $x$ in the expansion of $\\left(x^2 + \\frac{1}{x}\\right)^6$ is:',
      options: [],
      correctAnswer: '15',
      solutionText: 'General term $T_{r+1} = \\binom{6}{r} x^{12-2r} x^{-r} = \\binom{6}{r} x^{12-3r}$. Setting $12 - 3r = 0 \\implies r = 4$. Thus $\\binom{6}{4} = 15$.',
      sortOrder: 12
    }
  ]);

  // Fix JFT05-M2 option C as correct
  await Question.updateOne(
    { questionCode: 'JFT05-M2' },
    {
      $set: {
        correctAnswer: 'C',
        'options.0.isCorrect': false,
        'options.2.isCorrect': true
      }
    }
  );

  // 2. RESULT PUBLISHED EXAM: JEE Main Full Test 04 (with pre-populated attempts for analytics)
  const exam04 = await Exam.create({
    examCode: 'JEE-FT-04',
    examName: 'JEE Main Full Test 04',
    examCategory: 'JEE Main',
    description: 'Comprehensive full test with published results and topic diagnostics.',
    durationMinutes: 180,
    totalQuestions: 6,
    totalMarks: 24,
    targetBatches: ['XII JEE-A', 'XII JEE-B'],
    scheduledStart: new Date(Date.now() - 3 * 86400000),
    status: 'result_published',
    publishedAt: new Date(Date.now() - 3 * 86400000),
    resultPublishedAt: new Date(Date.now() - 2 * 86400000),
    createdBy: admin._id,
    sections: [
      { sectionId: 'PHY', sectionName: 'Physics', subject: 'Physics', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 2, sortOrder: 1 },
      { sectionId: 'CHE', sectionName: 'Chemistry', subject: 'Chemistry', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 2, sortOrder: 2 },
      { sectionId: 'MAT', sectionName: 'Mathematics', subject: 'Mathematics', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 2, sortOrder: 3 }
    ]
  });

  const q04 = await Question.insertMany([
    {
      questionCode: 'JFT04-P1',
      examId: exam04._id,
      sectionId: 'PHY',
      subject: 'Physics',
      chapter: 'Rotational motion',
      topic: 'Rolling motion',
      topicCode: 'P-ROT-04',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'A hollow cylinder and a solid cylinder of equal mass and radius roll down an incline. Which reaches the bottom first?',
      options: [
        { key: 'A', text: 'Hollow cylinder', isCorrect: false },
        { key: 'B', text: 'Solid cylinder', isCorrect: true },
        { key: 'C', text: 'Both reach together', isCorrect: false },
        { key: 'D', text: 'Depends on mass', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'Solid cylinder has smaller $k^2/R^2 = 1/2$ compared to hollow cylinder ($k^2/R^2 = 1$), so it has greater acceleration.',
      sortOrder: 1
    },
    {
      questionCode: 'JFT04-P2',
      examId: exam04._id,
      sectionId: 'PHY',
      subject: 'Physics',
      chapter: 'Current Electricity',
      topic: 'Wheatstone bridge',
      topicCode: 'P-CUR-03',
      questionType: 'mcq_single',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'In a balanced Wheatstone bridge, if the galvanometer and cell are interchanged, the balance point:',
      options: [
        { key: 'A', text: 'Shifts towards the battery', isCorrect: false },
        { key: 'B', text: 'Shifts towards the resistor', isCorrect: false },
        { key: 'C', text: 'Remains unchanged', isCorrect: true },
        { key: 'D', text: 'Becomes zero', isCorrect: false }
      ],
      correctAnswer: 'C',
      solutionText: 'The balance condition $P/Q = R/S$ is symmetric with respect to battery and galvanometer positions.',
      sortOrder: 2
    },
    {
      questionCode: 'JFT04-C1',
      examId: exam04._id,
      sectionId: 'CHE',
      subject: 'Chemistry',
      chapter: 'Ionic equilibrium',
      topic: 'Buffer solutions',
      topicCode: 'C-IEQ-04',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'Which of the following mixtures acts as an acidic buffer?',
      options: [
        { key: 'A', text: '$\\text{HCl} + \\text{NaCl}$', isCorrect: false },
        { key: 'B', text: '$\\text{CH}_3\\text{COOH} + \\text{CH}_3\\text{COONa}$', isCorrect: true },
        { key: 'C', text: '$\\text{NH}_4\\text{OH} + \\text{NH}_4\\text{Cl}$', isCorrect: false },
        { key: 'D', text: '$\\text{NaOH} + \\text{NaCl}$', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'An acidic buffer consists of a weak acid ($\\text{CH}_3\\text{COOH}$) and its salt with a strong base ($\\text{CH}_3\\text{COONa}$).',
      sortOrder: 3
    },
    {
      questionCode: 'JFT04-C2',
      examId: exam04._id,
      sectionId: 'CHE',
      subject: 'Chemistry',
      chapter: 'Electrochemistry',
      topic: 'Nernst equation',
      topicCode: 'C-ELC-02',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'Standard electrode potential of $\\text{SHE}$ (Standard Hydrogen Electrode) at $298\\text{ K}$ is:',
      options: [
        { key: 'A', text: '$0.00\\text{ V}$', isCorrect: true },
        { key: 'B', text: '$1.00\\text{ V}$', isCorrect: false },
        { key: 'C', text: '$-0.76\\text{ V}$', isCorrect: false },
        { key: 'D', text: '$+0.34\\text{ V}$', isCorrect: false }
      ],
      correctAnswer: 'A',
      solutionText: 'By convention, the standard hydrogen electrode potential is taken as $0.00\\text{ V}$ at all temperatures.',
      sortOrder: 4
    },
    {
      questionCode: 'JFT04-M1',
      examId: exam04._id,
      sectionId: 'MAT',
      subject: 'Mathematics',
      chapter: 'Definite integration',
      topic: 'Leibniz rule',
      topicCode: 'M-DEF-04',
      questionType: 'mcq_single',
      difficulty: 'hard',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'The value of $\\int_{-\\pi/2}^{\\pi/2} \\sin^3 x \\cos^2 x\\,dx$ is:',
      options: [
        { key: 'A', text: '$2/5$', isCorrect: false },
        { key: 'B', text: '$0$', isCorrect: true },
        { key: 'C', text: '$1/5$', isCorrect: false },
        { key: 'D', text: '$\\pi/4$', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'Since $f(x) = \\sin^3 x \\cos^2 x$ is an odd function, its integral over $[-\\pi/2, \\pi/2]$ is $0$.',
      sortOrder: 5
    },
    {
      questionCode: 'JFT04-M2',
      examId: exam04._id,
      sectionId: 'MAT',
      subject: 'Mathematics',
      chapter: 'Complex numbers',
      topic: 'Geometry of complex numbers',
      topicCode: 'M-CPX-06',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'If $|z - 2| = |z - 4|$, then the locus of $z$ in the Argand plane is:',
      options: [
        { key: 'A', text: 'A circle of radius 2', isCorrect: false },
        { key: 'B', text: 'The line $\\text{Re}(z) = 3$', isCorrect: true },
        { key: 'C', text: 'The line $\\text{Im}(z) = 3$', isCorrect: false },
        { key: 'D', text: 'An ellipse', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'The locus of points equidistant from $(2,0)$ and $(4,0)$ is the perpendicular bisector $x = 3$, i.e., $\\text{Re}(z) = 3$.',
      sortOrder: 6
    }
  ]);

  // Seed attempts for exam04
  const sampleAttempts = [
    {
      student: mainStudent,
      picks: ['A', 'C', 'B', 'A', 'B', 'C'], // 4 right, 2 wrong = 14/24
      times: [340, 95, 110, 80, 370, 290]
    },
    {
      student: extraStudents[0], // Diya
      picks: ['B', 'C', 'B', 'A', 'B', 'B'], // 6 right = 24/24
      times: [180, 75, 90, 60, 150, 120]
    },
    {
      student: extraStudents[1], // Rohan
      picks: ['B', 'A', 'B', 'B', 'A', 'B'], // 3 right, 3 wrong = 9/24
      times: [210, 140, 130, 100, 250, 180]
    }
  ];

  for (const sa of sampleAttempts) {
    await ExamAttempt.create({
      examId: exam04._id,
      studentId: sa.student._id,
      status: 'submitted',
      startedAt: new Date(Date.now() - 3 * 86400000),
      submittedAt: new Date(Date.now() - 3 * 86400000 + 3600000),
      timeRemainingSeconds: 6000,
      answers: q04.map((q, idx) => ({
        questionId: q._id,
        sectionId: q.sectionId,
        subject: q.subject,
        selectedOptions: [sa.picks[idx]],
        visited: true,
        timeSpentSeconds: sa.times[idx]
      }))
    });
  }
  await evaluateExamAttempts(exam04._id);

  // 3. SCHEDULED EXAM: NEET Part Test 03
  const examNeet = await Exam.create({
    examCode: 'NEET-PT-03',
    examName: 'NEET Part Test 03',
    examCategory: 'NEET',
    description: 'NCERT-aligned NEET test covering Cell Biology, Genetics, Electrostatics & Equilibrium.',
    durationMinutes: 200,
    totalQuestions: 3,
    totalMarks: 12,
    targetBatches: ['XII NEET', 'XI NEET'],
    scheduledStart: new Date(Date.now() + 86400000),
    status: 'published',
    publishedAt: new Date(),
    createdBy: admin._id,
    sections: [
      { sectionId: 'BIO', sectionName: 'Biology', subject: 'Biology', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 3, sortOrder: 1 }
    ]
  });

  await Question.insertMany([
    {
      questionCode: 'NPT03-B1',
      examId: examNeet._id,
      sectionId: 'BIO',
      subject: 'Biology',
      chapter: 'Cell Biology',
      topic: 'Mitochondria & Respiration',
      topicCode: 'B-CEL-01',
      questionType: 'mcq_single',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'In eukaryotic cells, the Krebs cycle (citric acid cycle) takes place in the:',
      options: [
        { key: 'A', text: 'Cytoplasm', isCorrect: false },
        { key: 'B', text: 'Mitochondrial matrix', isCorrect: true },
        { key: 'C', text: 'Inner mitochondrial membrane', isCorrect: false },
        { key: 'D', text: 'Golgi apparatus', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'Enzymes of the TCA / Krebs cycle are located in the mitochondrial matrix (except succinate dehydrogenase on the inner membrane).',
      sortOrder: 1
    },
    {
      questionCode: 'NPT03-B2',
      examId: examNeet._id,
      sectionId: 'BIO',
      subject: 'Biology',
      chapter: 'Molecular Basis of Inheritance',
      topic: 'DNA Replication',
      topicCode: 'B-GEN-04',
      questionType: 'mcq_single',
      difficulty: 'medium',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'Which enzyme is responsible for joining Okazaki fragments on the lagging strand during DNA replication?',
      options: [
        { key: 'A', text: 'DNA Helicase', isCorrect: false },
        { key: 'B', text: 'DNA Polymerase I', isCorrect: false },
        { key: 'C', text: 'DNA Ligase', isCorrect: true },
        { key: 'D', text: 'Primase', isCorrect: false }
      ],
      correctAnswer: 'C',
      solutionText: 'DNA Ligase seals the nicks between adjacent Okazaki fragments by forming phosphodiester bonds.',
      sortOrder: 2
    },
    {
      questionCode: 'NPT03-B3',
      examId: examNeet._id,
      sectionId: 'BIO',
      subject: 'Biology',
      chapter: 'Human Physiology',
      topic: 'Cardiac Cycle',
      topicCode: 'B-PHY-02',
      questionType: 'mcq_single',
      difficulty: 'easy',
      positiveMarks: 4,
      negativeMarks: 1,
      questionText: 'The first heart sound ("lub") is associated with the closure of:',
      options: [
        { key: 'A', text: 'Semilunar valves', isCorrect: false },
        { key: 'B', text: 'Tricuspid and bicuspid (AV) valves', isCorrect: true },
        { key: 'C', text: 'Aortic valve only', isCorrect: false },
        { key: 'D', text: 'Pulmonary valve only', isCorrect: false }
      ],
      correctAnswer: 'B',
      solutionText: 'The first heart sound (S1 / "lub") is produced by closure of the atrioventricular (tricuspid and bicuspid) valves at the start of ventricular systole.',
      sortOrder: 3
    }
  ]);

  // 4. DRAFT EXAM: JEE Advanced Part Test 02
  await Exam.create({
    examCode: 'JADV-PT-02',
    examName: 'JEE Advanced Part Test 02',
    examCategory: 'JEE Advanced',
    description: 'Draft paper ready for Admin review and publishing.',
    durationMinutes: 180,
    totalQuestions: 0,
    totalMarks: 0,
    targetBatches: ['XII JEE-A'],
    scheduledStart: new Date(Date.now() + 7 * 86400000),
    status: 'draft',
    createdBy: admin._id,
    sections: [
      { sectionId: 'PHY', sectionName: 'Physics', subject: 'Physics', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 10, sortOrder: 1 },
      { sectionId: 'CHE', sectionName: 'Chemistry', subject: 'Chemistry', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 10, sortOrder: 2 },
      { sectionId: 'MAT', sectionName: 'Mathematics', subject: 'Mathematics', questionType: 'mcq_single', positiveMarks: 4, negativeMarks: 1, numberOfQuestions: 10, sortOrder: 3 }
    ]
  });

  console.log('[Seed] Seed complete! Admin: admin@examportal.in / Admin@123 | Student: student@examportal.in / Student@123');
}
