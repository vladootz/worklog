<?php

class Config
{
    public string $home;
    public string $claudeProjectsDir;
    public string $opencodeDb;
    public string $piAgentDir;
    public string $dbPath;
    public string $machine;
    public int $gapMinutes = 15;
    public int $minBlockSeconds = 60;
    public int $port = 8111;
    // The Ollama server on the Mac mini (Tailscale), the same model opencode and pi use.
    public string $ollamaUrl = 'http://100.123.42.12:11434';
    public string $ollamaModel = 'qwen4:35b-a3b-nvfp4';
    // Must cover the dashboard's default range (last 30 days), or days 15-30 are
    // visible with no digest and the UI has nothing to show in "Delivered".
    // Widening is cheap at rest: Digests::run() hashes each project-day's inputs and
    // only calls Ollama on a miss, so this costs sha1s per pass, not model calls.
    public int $digestDays = 30;
    // Presence (bin/presence → presence.log): a no-input stretch longer than
    // presenceIdleMinutes is "away", minus its first presenceIdleMinutes (reading is work).
    public string $presenceLog;
    public int $presenceIdleMinutes = 5;
    // With presence data, a session gap up to this long counts where you were at the keyboard.
    public int $presenceBridgeMinutes = 60;
    // Samples further apart than this mean the sampler was off or the Mac asleep:
    // presence is unknown there and the plain gap rule applies.
    public int $presenceMaxSampleGapSeconds = 150;

    public function __construct()
    {
        $this->home = rtrim((string) (getenv('HOME') ?: '/Users/' . get_current_user()), '/');
        $this->claudeProjectsDir = $this->home . '/.claude/projects';
        $this->opencodeDb = $this->home . '/.local/share/opencode/opencode.db';
        $this->piAgentDir = $this->home . '/.pi/agent';
        $this->dbPath = dirname(__DIR__) . '/ai-worklog.db';
        $this->presenceLog = dirname(__DIR__) . '/presence.log';
        $this->machine = php_uname('n');
        self::initTimezone();
    }

    /**
     * Absolute path to a CLI php binary the web layer can shell out to for ingest.
     * Under Herd/nginx the request runs on PHP-FPM whose PATH usually lacks `php`
     * (macOS ships none), so `exec('php ...')` would fail — resolve it explicitly.
     * Order: $WORKLOG_PHP → `php` on PATH → Herd's bundled CLI → Homebrew.
     */
    public function phpCli(): string
    {
        $env = getenv('WORKLOG_PHP');
        if ($env && is_executable($env)) {
            return $env;
        }
        $onPath = trim((string) @shell_exec('command -v php 2>/dev/null'));
        if ($onPath !== '' && is_executable($onPath)) {
            return $onPath;
        }
        $candidates = [
            $this->home . '/Library/Application Support/Herd/bin/php',
            '/opt/homebrew/bin/php',
            '/opt/homebrew/opt/php@8.2/bin/php',
            '/usr/local/bin/php',
            '/usr/bin/php',
        ];
        foreach ($candidates as $c) {
            if (is_executable($c)) {
                return $c;
            }
        }
        return 'php'; // last resort — let exec fail loudly if truly unavailable
    }

    public static function initTimezone(): void
    {
        // The system timezone must win over php.ini (Homebrew ships UTC),
        // otherwise late-night sessions land on the wrong billing day.
        $zone = self::systemZone();
        if ($zone !== null) {
            date_default_timezone_set($zone);
            return;
        }
        if (!ini_get('date.timezone')) {
            date_default_timezone_set('UTC');
        }
    }

    /** The Mac's current zone (e.g. "Asia/Tokyo"), or null when it cannot be read. */
    public static function systemZone(): ?string
    {
        $link = @readlink('/etc/localtime');
        return $link !== false && preg_match('#zoneinfo/(.+)$#', $link, $m) ? $m[1] : null;
    }
}
