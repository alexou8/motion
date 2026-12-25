import type { ActionType } from '@/core/policy';
import type { Course, CourseTask, DateMention, PageContent, PageType, Confidence } from '@/core/domain';

export interface AdapterInput {
  readonly url: string;
  readonly document: Document;
  readonly now: Date;
  readonly timeZone: string;
}

export interface PageDetection {
  readonly pageType: PageType;
  readonly confidence: Confidence;
  readonly warnings: string[];
}

export interface LearningPlatformAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly hostPatterns: readonly RegExp[];
  matchesHost(url: string): boolean;
  classifyUrl(url: string): PageType | null;
  courseIdForUrl(url: string): string | null;
  /**
   * What makes two URLs the same page: the course and item they name, without
   * view, session or tracking parameters. Null when it cannot be parsed.
   */
  pageIdentity(url: string): string | null;
  /** The course and item ids an address states in its path or query, under one name each. */
  itemIds(url: string): ReadonlyMap<string, ReadonlySet<string>>;
  isLegacyTaskId(id: string, courseId: string): boolean;
  detectPage(input: AdapterInput): PageDetection | null;
  extractCourse(input: AdapterInput): Course | null;
  extractTasks(input: AdapterInput): CourseTask[];
  /** Course text on this page that states a date, unmatched and uninterpreted. */
  extractDateMentions(input: AdapterInput): DateMention[];
  extractPageContent(input: AdapterInput): PageContent;
  getSupportedActions(pageType: PageType): readonly ActionType[];
}
