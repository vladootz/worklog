<?php

/**
 * Ingests pi session transcripts from ~/.pi/agent/sessions (and an optional
 * custom sessionDir in ~/.pi/agent/settings.json).
 * Idempotent: a changed session is deleted and re-inserted wholesale.
 */
class PiSource
{
    public function __construct(
        private Db $db,
        private Config $config,
    ) {
    }

    /** @return array{sessions:int, skipped:int} */
    public function ingest(): array
    {
        $stats = ['sessions' => 0, 'skipped' => 0];
        foreach ($this->collectFiles() as $file) {
            if (!$this->filesChanged([$file])) {
                $stats['skipped']++;
                continue;
            }
            $result = $this->ingestSession($file);
            if ($result === 'invalid') {
                continue;
            }
            $this->rememberFiles([$file]);
            if ($result === 'ingested') {
                $stats['sessions']++;
            } else {
                $stats['skipped']++;
            }
        }
        return $stats;
    }

    /** @return list<string> */
    private function collectFiles(): array
    {
        $defaultDir = $this->config->piAgentDir . '/sessions';
        $files = glob($defaultDir . '/*/*.jsonl') ?: [];

        $customDir = $this->customSessionDir();
        if ($customDir !== null) {
            $defaultReal = realpath($defaultDir) ?: $defaultDir;
            $customReal = realpath($customDir) ?: $customDir;
            if ($customReal !== $defaultReal) {
                $files = array_merge($files, glob($customDir . '/*.jsonl') ?: []);
            }
        }

        $seen = [];
        $unique = [];
        foreach ($files as $file) {
            $key = realpath($file) ?: $file;
            if (isset($seen[$key])) {
                continue;
            }
            $seen[$key] = true;
            $unique[] = $file;
        }
        return $unique;
    }

    private function customSessionDir(): ?string
    {
        $settingsPath = $this->config->piAgentDir . '/settings.json';
        if (!is_file($settingsPath)) {
            return null;
        }
        $raw = @file_get_contents($settingsPath);
        if ($raw === false) {
            return null;
        }
        $settings = json_decode($raw, true);
        $dir = $settings['sessionDir'] ?? null;
        if (!is_string($dir) || $dir === '') {
            return null;
        }
        if ($dir === '~') {
            $dir = $this->config->home;
        } elseif (str_starts_with($dir, '~/')) {
            $dir = $this->config->home . substr($dir, 1);
        }
        return str_starts_with($dir, '/') ? rtrim($dir, '/') : null;
    }

    private function filesChanged(array $files): bool
    {
        foreach ($files as $file) {
            $stat = @stat($file);
            if ($stat === false) {
                continue;
            }
            $row = $this->db->one('SELECT mtime, size FROM ingest_state WHERE path = ?', [$file]);
            if ($row === null || (int) $row['mtime'] !== $stat['mtime'] || (int) $row['size'] !== $stat['size']) {
                return true;
            }
        }
        return false;
    }

    private function rememberFiles(array $files): void
    {
        foreach ($files as $file) {
            $stat = @stat($file);
            if ($stat === false) {
                continue;
            }
            $this->db->exec(
                'INSERT INTO ingest_state (path, mtime, size) VALUES (?, ?, ?)
                 ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size',
                [$file, $stat['mtime'], $stat['size']]
            );
        }
    }

    /** @return 'ingested'|'empty'|'invalid' */
    private function ingestSession(string $file): string
    {
        $handle = @fopen($file, 'r');
        if ($handle === false) {
            return 'invalid';
        }
        $firstLine = fgets($handle);
        if ($firstLine === false) {
            fclose($handle);
            return 'invalid';
        }
        $header = json_decode($firstLine, true);
        if (
            !is_array($header)
            || ($header['type'] ?? '') !== 'session'
            || !is_string($header['id'] ?? null) || $header['id'] === ''
            || !is_string($header['cwd'] ?? null) || $header['cwd'] === ''
        ) {
            fclose($handle);
            return 'invalid';
        }

        $uuid = $header['id'];
        $dir = $header['cwd'];
        $isFork = is_string($header['parentSession'] ?? null) && $header['parentSession'] !== '';
        $headerMs = null;
        if ($isFork) {
            $headerMs = is_string($header['timestamp'] ?? null)
                ? self::parseIsoMillis($header['timestamp'])
                : null;
            if ($headerMs === null) {
                fclose($handle);
                return 'invalid';
            }
        }

        $events = [];
        $prompts = [];
        $title = null;
        $firstPrompt = null;
        $tokensIn = 0;
        $tokensOut = 0;
        $cost = 0.0;

        while (($line = fgets($handle)) !== false) {
            $j = json_decode($line, true);
            if (!is_array($j)) {
                continue;
            }

            $entryMs = isset($j['timestamp']) && is_string($j['timestamp'])
                ? self::parseIsoMillis($j['timestamp'])
                : null;
            if ($isFork && ($entryMs === null || $entryMs <= $headerMs)) {
                continue;
            }

            $type = $j['type'] ?? '';
            // Idle cache warming writes these for up to 30 min after the last turn: cost, not activity.
            if ($type === 'usage') {
                if (is_array($j['usage'] ?? null)) {
                    self::addUsage($j['usage'], $tokensIn, $tokensOut, $cost);
                }
                continue;
            }

            if ($entryMs !== null) {
                $events[] = intdiv($entryMs, 1000);
            }

            if ($type === 'session_info') {
                $name = $j['name'] ?? null;
                $title = (is_string($name) && trim($name) !== '') ? trim($name) : null;
                continue;
            }

            if ($type !== 'message' || !is_array($j['message'] ?? null)) {
                continue;
            }

            $msg = $j['message'];
            $role = $msg['role'] ?? '';
            if ($role === 'user') {
                if ($entryMs !== null) {
                    $prompts[] = intdiv($entryMs, 1000);
                }
                if ($firstPrompt === null) {
                    $firstPrompt = self::extractFirstPrompt($msg['content'] ?? null);
                }
            } elseif ($role === 'assistant' && is_array($msg['usage'] ?? null)) {
                self::addUsage($msg['usage'], $tokensIn, $tokensOut, $cost);
            }
        }
        fclose($handle);

        if ($events === []) {
            return 'empty';
        }
        sort($events);
        sort($prompts);

        $effectiveTitle = $title ?? ($firstPrompt !== null ? mb_substr($firstPrompt, 0, 80) : null);

        $this->db->exec(
            'DELETE FROM sessions WHERE source = ? AND source_session_id = ? AND machine = ?',
            ['pi', $uuid, $this->config->machine]
        );
        $this->db->exec(
            'INSERT INTO sessions (source, source_session_id, machine, dir, title, first_prompt, started_at, ended_at,
                                   cost, tokens_in, tokens_out, files_changed, additions, deletions)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [
                'pi',
                $uuid,
                $this->config->machine,
                $dir,
                $effectiveTitle,
                $firstPrompt,
                $events[0],
                $events[count($events) - 1],
                $cost,
                $tokensIn,
                $tokensOut,
                null,
                null,
                null,
            ]
        );
        $sessionId = (int) $this->db->pdo->lastInsertId();
        $this->db->projectIdForDir($dir);
        (new Timeline($this->db, $this->config))->store($sessionId, $dir, $events, $prompts);
        return 'ingested';
    }

    private static function addUsage(array $u, int &$tokensIn, int &$tokensOut, float &$cost): void
    {
        $tokensIn += (int) ($u['input'] ?? 0) + (int) ($u['cacheRead'] ?? 0) + (int) ($u['cacheWrite'] ?? 0);
        $tokensOut += (int) ($u['output'] ?? 0);
        $cost += (float) ($u['cost']['total'] ?? 0);
    }

    private static function extractFirstPrompt(mixed $content): ?string
    {
        $raw = null;
        if (is_string($content)) {
            $raw = $content;
        } elseif (is_array($content)) {
            $parts = [];
            foreach ($content as $part) {
                if (($part['type'] ?? '') === 'text' && is_string($part['text'] ?? null)) {
                    $parts[] = $part['text'];
                }
            }
            if ($parts !== []) {
                $raw = implode("\n", $parts);
            }
        }

        if ($raw === null) {
            return null;
        }

        // Anchor to start so quoted <skill> tags inside user text stay intact.
        if (preg_match('/^\s*<skill\b[^>]*>.*?<\/skill>\s*/s', $raw, $m)) {
            $stripped = trim(substr($raw, strlen($m[0])));
            if ($stripped !== '') {
                return mb_substr($stripped, 0, 500);
            }
            if (preg_match('/\bname="([^"]+)"/', $m[0], $nm)) {
                return mb_substr('/' . $nm[1], 0, 500);
            }
            return null;
        }

        $trimmed = trim($raw);
        return $trimmed !== '' ? mb_substr($trimmed, 0, 500) : null;
    }

    private static function parseIsoMillis(string $ts): ?int
    {
        try {
            $dt = new DateTimeImmutable($ts);
        } catch (\Throwable) {
            return null;
        }
        return ((int) $dt->format('U')) * 1000 + (int) $dt->format('v');
    }
}
