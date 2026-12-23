import Batch from './models/Batch.js';
import User from './models/User.js';
import ExamAttempt from './models/ExamAttempt.js';

export const className = n => Number(n) === 13 ? '12th passed' : 'Class ' + Number(n);
export const validClass = value => /^(Class ([5-9]|1[012])|12th passed)$/.test(value);

export function normalizeClass(value) {
  const text = String(value || '').trim();
  if (/^12th pass(ed)?$/i.test(text)) return '12th passed';
  const token = text.replace(/^class\s*/i, '').split(/[\s-]/)[0].toUpperCase();
  const roman = ['V','VI','VII','VIII','IX','X','XI','XII'];
  const number = roman.includes(token) ? roman.indexOf(token) + 5 : Number(token);
  return validClass(className(number)) ? className(number) : '';
}

export async function validatePlacement(schoolId, level, targets, name) {
  if (!validClass(level)) return 'Choose a valid class.';
  if (!name || name === 'Unassigned') return null;
  const batch = await Batch.findOne({ schoolId, batchName: name, isActive: true }).lean();
  if (!batch) return 'Select an active batch at this school.';
  if (level !== batch.classLevel) return 'The batch belongs to ' + batch.classLevel + '. Choose a matching class.';
  if (!Array.isArray(targets) || !targets.includes(batch.targetExam)) return 'Choose a ' + batch.targetExam + ' batch or change the target exam.';
  return null;
}

export function eligible(exam, student) {
  return String(exam.schoolId) === String(student.schoolId) &&
    student.approvalStatus === 'approved' &&
    student.classLevel === className(exam.classNo) &&
    (!student.preparingFor?.length || student.preparingFor.includes(exam.examCategory)) &&
    !!exam.targetBatches?.includes(student.batchName) &&
    !(exam.removedStudents || []).some(id => String(id) === String(student._id));
}

export async function audience(exam) {
  const names = exam.targetBatches || [];
  if (!Array.isArray(names) || !names.length) return { error: 'Select at least one batch before publishing.' };
  const classLevel = className(exam.classNo || 12);
  const batches = await Batch.find({
    schoolId: exam.schoolId, batchName: { $in: names }, isActive: true,
    classLevel, targetExam: exam.examCategory || 'JEE Main'
  }).lean();
  if (batches.length !== names.length) return { error: 'Select active batches matching the class and exam category.' };
  const students = await User.find({
    schoolId: exam.schoolId, role: 'student', approvalStatus: 'approved', classLevel,
    batchName: { $in: names }, _id: { $nin: [...(exam.disabledStudents || []), ...(exam.removedStudents || [])] }
  }).select('name rollNo batchName preparingFor').sort({ batchName: 1, name: 1 }).lean();
  return { students: students.filter(s => !s.preparingFor?.length || s.preparingFor.includes(exam.examCategory || 'JEE Main')) };
}

export async function activeAttempt(ids) {
  return ids.length && await ExamAttempt.exists({ studentId: { $in: ids }, status: { $in: ['in_progress','paused'] } });
}
