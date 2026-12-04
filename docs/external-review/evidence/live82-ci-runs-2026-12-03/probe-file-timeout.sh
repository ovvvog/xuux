#!/usr/bin/env bash
# مِسبارُ التشخيص (‏التشغيلُ 1 من السلسلة الثانية): هل يُمكنُ أن يُسكِتَ اختبارٌ متزامنٌ معلَّقٌ
# في `execFileSync` بلا سقفٍ سجلَّ CI عشرين دقيقةً تحتَ `--test-timeout=120000`؟
# يبني ملفَّ اختبارٍ مؤقّتاً يستدعي فرعيةً لا تنتهي ويشغّلُه بمهلةِ ملفٍّ قصيرة (‏2 ث).
# الناتجُ المقيس (‏Node 20.20.2): يُقتَلُ الملفُّ بعدَ ~2 ث بـ`testTimeoutFailure`، لأنّ المهلةَ
# تُطبِّقُها العمليةُ الأمُّ على الملفِّ كلِّه (‏عزلُ العمليات) لا حلقةُ أحداثِ الملفِّ المحجوبة.
set -u
t=$(mktemp -d); trap 'pkill -9 -f "$t/hang.mjs" 2>/dev/null; rm -rf "$t"' EXIT
printf "setInterval(() => {}, 1 << 30);\n" > "$t/hang.mjs"
cat > "$t/probe.test.mjs" <<JS
import test from 'node:test';
import { execFileSync } from 'node:child_process';
test('فرعيةٌ معلّقةٌ بلا سقف', () => { execFileSync(process.execPath, ['$t/hang.mjs'], { stdio: 'ignore' }); });
JS
s=$(date +%s); timeout 60 node --test --test-timeout=2000 "$t/probe.test.mjs" > "$t/out.tap" 2>&1; rc=$?
echo "rc=$rc elapsed=$(( $(date +%s) - s ))s"; grep -E "failureType|error:" "$t/out.tap"
