# NuEra Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default Deny & Server-Managed Credentials**: `admin_auth`, `server_config`, `sessions`, `students`, `student_module_unlocks`, `module_completions`, and `quiz_attempts` contain sensitive credentials, MFA secrets, PII, session token hashes, or graded answer keys and are strictly locked down (`allow read, write: if false;`) against direct client SDK access.
2. **Verified Admin Only Mutations**: Direct client writes to `courses`, `modules`, `quizzes`, and `certificates` are restricted to verified administrators (`isAdmin()` checking `request.auth != null && request.auth.token.email_verified == true` and admin registry/email).
3. **Strict Path & Payload Bounds**: Every document ID path variable must satisfy `isValidId()`, and every string/list field enforces strict `.size()` and `keys().hasAll()` / `keys().hasOnly()` constraints.
4. **No Blanket Reads**: No `allow read: if true;` or `allow list: if isSignedIn();` blanket rules exist anywhere.
5. **Relational Integrity**: Modules, quizzes, and replies require valid parent references (`exists(...)`) and immutable parent/owner fields on update.

## 2. The "Dirty Dozen" Attack Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read on `/students/stu_1`
2. Unauthenticated read on `/admin_auth/admin_1`
3. Authenticated non-admin read on `/server_config/credential_vault_key`
4. Authenticated non-admin read on `/sessions/abc123`
5. Authenticated user creating a document in `/courses/course_x` without admin status
6. Authenticated user adding a ghost field `{ isAdmin: true }` to `/forum_posts/post_1`
7. Authenticated user spoofing `authorId` in `/forum_posts/post_1` to another user's UID
8. Unverified email user (`email_verified: false`) attempting a write to `/forum_posts/post_1`
9. Authenticated user injecting a 2KB string into document ID `/courses/{1500-char-id}`
10. Authenticated user creating a `/forum_replies/rep_1` referencing a non-existent `postId`
11. Authenticated user mutating immutable `authorId` or `createdAt` during an update on `/forum_posts/post_1`
12. Authenticated user modifying `quizzes/quiz_1` to read answer keys or alter `passingScore`
