/**
 * ‏`WL-638` — ‏`LIVE-75/RLS-SILENT-SKIP`: المصفوفةُ الحتميّةُ لـUPDATE وحدَه (‏`tests/helpers/silent-skip-matrix.mjs`). تُتخطّى بلا
 * `DATABASE_URL`. ملفٌّ لكلِّ عمليّةٍ لمهلةِ الملفّ (‏120 ث) ولتُرى كلُّ عمليّةٍ على حدة.
 */

import { defineSilentSkipMatrix } from '../helpers/silent-skip-matrix.mjs';

defineSilentSkipMatrix('UPDATE');
