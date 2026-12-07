import React, { useState } from 'react';
import { Award, CheckCircle2, ClipboardCheck, HelpCircle, RotateCcw, XCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { CourseQuiz } from '../types';

interface QuizEngineProps {
  quiz: CourseQuiz;
  onCompleted: () => void;
  onOpenCertifications?: () => void;
}

export const QuizEngine: React.FC<QuizEngineProps> = ({ quiz, onCompleted, onOpenCertifications }) => {
  const { t } = useLanguage();
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{
    score: number;
    passed: boolean;
    passingScore: number;
    correctCount: number;
    totalQuestions: number;
    feedback: Array<{
      questionId: string;
      selectedIndex: number;
      correctIndex: number;
      isCorrect: boolean;
      rationale: string;
    }>;
    issuedCertificate?: { id: string; verificationCode: string } | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest(`/api/student/quizzes/${quiz.id}/submit`, {
        method: 'POST',
        body: JSON.stringify({ answers }),
      });
      setResult(res);
      onCompleted();
    } catch (err: any) {
      setError(err.message || t.unableSubmitQuiz);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetake = () => {
    setResult(null);
    setAnswers({});
    setError(null);
  };

  const answeredCount = quiz.questions.filter((q) => answers[q.id] !== undefined).length;
  const allAnswered = quiz.questions.length > 0 && answeredCount === quiz.questions.length;

  return (
    <div className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200/70 dark:border-slate-800/70">
        <div className="min-w-0 space-y-1">
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-400">
            <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />
            <span>{quiz.isFinalExam ? t.boardFinalExam : t.moduleCompetencyQuiz}</span>
          </p>
          <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">{quiz.title}</h3>
        </div>
        <div className="text-start sm:text-end text-xs text-slate-600 dark:text-slate-400 space-y-0.5 shrink-0">
          <p>
            <span className="font-mono-num font-semibold text-slate-900 dark:text-white">{quiz.questions.length}</span>{' '}
            {t.questionsWord} · {t.passThresholdPrefix}{' '}
            <strong className="font-mono-num text-slate-900 dark:text-white">{quiz.passingScore}%</strong>
          </p>
          {quiz.bestScore !== null && quiz.bestScore !== undefined && (
            <p>
              {t.bestScoreLabel}{' '}
              <strong
                className={`font-mono-num ${
                  quiz.passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-teal-700 dark:text-teal-400'
                }`}
              >
                {quiz.bestScore}%
              </strong>{' '}
              · {quiz.passed ? t.passedStatus : t.attemptedStatus}
            </p>
          )}
        </div>
      </div>

      {result && (
        <div
          className={`rounded-xl border p-4 space-y-3 ${
            result.passed
              ? 'border-emerald-300/80 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/40'
              : 'border-amber-300/80 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/40'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              {result.passed ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <HelpCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
              )}
              <span className="text-sm font-bold text-slate-900 dark:text-white">
                {result.passed ? t.assessmentPassed : t.reviewRationalesRetry} —{' '}
                <span className="font-mono-num">{result.score}%</span> ({result.correctCount}/{result.totalQuestions})
              </span>
            </div>
            <button
              type="button"
              onClick={handleRetake}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t.retakeAssessment}</span>
            </button>
          </div>
          {result.issuedCertificate && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-emerald-200/70 dark:border-emerald-800/60">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300 min-w-0">
                <Award className="w-4 h-4 shrink-0" />
                <span className="break-words">
                  {t.officialCertIssued}{' '}
                  <code className="font-mono-num">{result.issuedCertificate.verificationCode}</code>
                </span>
              </div>
              {onOpenCertifications && (
                <button
                  type="button"
                  onClick={onOpenCertifications}
                  className="rounded-lg bg-emerald-700 hover:bg-emerald-600 px-3 py-1.5 min-h-[36px] text-xs font-semibold text-white shrink-0 cursor-pointer"
                >
                  {t.viewCertificate}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {quiz.questions.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">{t.noQuestionsPublished}</div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          {quiz.questions.map((q, qIdx) => {
            const qFeedback = result?.feedback.find((f) => f.questionId === q.id);
            return (
              <div
                key={q.id}
                className="space-y-3 pt-4 first:pt-0 border-t first:border-t-0 border-slate-200/60 dark:border-slate-800/60"
              >
                <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                  <span className="font-mono-num text-teal-700 dark:text-teal-400 me-1.5">{qIdx + 1}.</span>
                  {q.prompt}
                </p>
                <div className="space-y-2">
                  {q.options.map((opt, optIdx) => {
                    const selected = answers[q.id] === optIdx;
                    const isCorrectOption = qFeedback && qFeedback.correctIndex === optIdx;
                    const isWrongPick = qFeedback && selected && !qFeedback.isCorrect;

                    return (
                      <label
                        key={optIdx}
                        className={`flex items-start gap-3 rounded-xl border px-3.5 sm:px-4 py-3 text-sm transition cursor-pointer min-h-[44px] ${
                          isCorrectOption
                            ? 'border-emerald-400 bg-emerald-50/75 dark:bg-emerald-950/35 dark:border-emerald-700'
                            : isWrongPick
                              ? 'border-rose-400 bg-rose-50/75 dark:bg-rose-950/35 dark:border-rose-700'
                              : selected
                                ? 'border-teal-600 bg-teal-50/65 dark:bg-teal-950/35 dark:border-teal-500'
                                : 'border-slate-200/80 dark:border-slate-800/80 hover:bg-white/60 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <input
                          type="radio"
                          name={`quiz-${quiz.id}-q-${q.id}`}
                          checked={selected}
                          disabled={Boolean(result)}
                          onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: optIdx }))}
                          className="mt-1 accent-teal-600 shrink-0"
                        />
                        <span className="flex-1 text-slate-800 dark:text-slate-200 min-w-0 break-words">{opt}</span>
                        {isCorrectOption && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />}
                        {isWrongPick && <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />}
                      </label>
                    );
                  })}
                </div>

                {qFeedback?.rationale && (
                  <p className="text-xs text-slate-700 dark:text-slate-300 nuera-glass-subtle border rounded-lg px-3.5 py-2.5 leading-relaxed">
                    <strong>{t.clinicalRationale}</strong> {qFeedback.rationale}
                  </p>
                )}
              </div>
            );
          })}

          {error && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-200/70 dark:border-slate-800/70">
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
              {t.questionsAnsweredCount(answeredCount, quiz.questions.length)}
            </span>
            {result ? (
              <button
                type="button"
                onClick={handleRetake}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg border nuera-glass-subtle px-5 py-2.5 min-h-[44px] text-sm font-semibold text-slate-800 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800/80 transition cursor-pointer"
              >
                <RotateCcw className="w-4 h-4 shrink-0" />
                <span>{t.retakeAssessment}</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!allAnswered || submitting}
                className="w-full sm:w-auto rounded-lg bg-[#081C54] dark:bg-teal-600 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 disabled:opacity-50 transition cursor-pointer"
              >
                {submitting ? t.gradingBtn : quiz.isFinalExam ? t.submitFinalExam : t.submitQuiz}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
};
