// The page a touched notification asks the iPhone app to open. The Lamio server puts it in the
// notification (`url`, a path of Lamio), and the app hands it to the Lamio page as a script, the
// same way as the push token (see `push` in lib.rs).
// Nothing of Tauri in this file, so its tests run on any machine:
//   rustc --edition 2021 --test src/open.rs -o /tmp/open-tests && /tmp/open-tests
use std::time::{Duration, Instant};

/// No page of Lamio has a longer address.
const MAX_LEN: usize = 300;

/// Once a first page got the path, a Lamio page that loads within this time gets it again: the
/// first one may have been on its way out (iOS closes the page's process while the app sleeps,
/// and the page is loaded again when the app comes back). The same path twice is harmless for
/// the page, and a reload later on opens nothing.
const AGAIN: Duration = Duration::from_secs(20);

/// A path of Lamio and nothing else: one `/` first (`//host` would be another site), then only
/// characters that can't end the JS string it is written into (no quote, no backslash, no space,
/// no line break).
pub fn is_page(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && path.len() <= MAX_LEN
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-./?=&%~+:@".contains(&b))
}

/// What the Lamio page runs to open that path (`onNativeOpen` in src/lib/native.ts reads it).
pub fn script(path: &str) -> Option<String> {
    if !is_page(path) {
        return None;
    }
    Some(format!(
        "window.__LAMIO_OPEN__ = \"{path}\"; window.dispatchEvent(new Event(\"lamio-open\"));"
    ))
}

/// The page of a touched notification, kept until a Lamio page has it.
pub struct Waiting {
    path: String,
    /// Set when a first page got it: after that moment no page gets it any more.
    until: Option<Instant>,
}

impl Waiting {
    /// Nothing for what is not a page of Lamio.
    pub fn new(path: String) -> Option<Self> {
        if !is_page(&path) {
            return None;
        }
        Some(Self { path, until: None })
    }

    /// The script for the Lamio page that is in the window at `now`. Nothing once its time has
    /// passed: it can be forgotten.
    pub fn hand_over(&mut self, now: Instant) -> Option<String> {
        match self.until {
            Some(until) if now > until => return None,
            Some(_) => {}
            None => self.until = Some(now + AGAIN),
        }
        script(&self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_of_lamio() {
        let pages = [
            "/",
            "/c/abc123",
            "/mail",
            "/mail?m=42",
            "/calendar?d=2026-12-02&v=week",
            "/c/a_b-c.d~e+f:g@h%20i",
        ];
        for path in pages {
            assert!(is_page(path), "{path}");
        }
    }

    #[test]
    fn anything_else_is_dropped() {
        let others = [
            "",
            "c/abc123",
            "//evil.example/c/abc123",
            "https://evil.example/c/abc123",
            "javascript:alert(1)",
            "/a b",
            "/a\"b",
            "/a'b",
            "/a`b",
            "/a\\b",
            "/\\evil.example",
            "/a\nb",
            "/a\rb",
            "/a\0b",
            "/a\u{2028}b",
            "/a\u{2029}b",
            "/a<b",
            "/</script><script>alert(1)</script>",
            "/a${b}",
            "/a;b",
            "/a#b",
            "/a(b)",
            "/é",
            "/\"; alert(1); \"",
        ];
        for path in others {
            assert!(!is_page(path), "{path:?}");
            assert_eq!(script(path), None, "{path:?}");
            assert!(Waiting::new(path.to_owned()).is_none(), "{path:?}");
        }
    }

    #[test]
    fn at_most_300_characters() {
        let longest = format!("/{}", "a".repeat(MAX_LEN - 1));
        assert_eq!(longest.len(), 300);
        assert!(is_page(&longest));
        assert!(!is_page(&format!("{longest}a")));
    }

    #[test]
    fn the_script_the_page_expects() {
        assert_eq!(
            script("/c/abc123").as_deref(),
            Some("window.__LAMIO_OPEN__ = \"/c/abc123\"; window.dispatchEvent(new Event(\"lamio-open\"));")
        );
        assert_eq!(
            script("/mail?m=42").as_deref(),
            Some("window.__LAMIO_OPEN__ = \"/mail?m=42\"; window.dispatchEvent(new Event(\"lamio-open\"));")
        );
    }

    #[test]
    fn an_encoded_quote_stays_text() {
        // Percent-encoded, a quote or a line break is plain text in the string: nothing decodes it.
        for path in ["/a%22b", "/a%27%5C", "/a%0Ab", "/%2F%2Fevil.example"] {
            assert_eq!(
                script(path),
                Some(format!(
                    "window.__LAMIO_OPEN__ = \"{path}\"; window.dispatchEvent(new Event(\"lamio-open\"));"
                ))
            );
        }
    }

    #[test]
    fn waits_as_long_as_no_page_got_it() {
        let start = Instant::now();
        let mut waiting = Waiting::new("/c/abc123".to_owned()).expect("a page of Lamio");
        // The waiting page, then a long sign-in: the first Lamio page comes an hour later.
        let first = start + Duration::from_secs(3600);
        assert_eq!(waiting.hand_over(first), script("/c/abc123"));
    }

    #[test]
    fn a_page_that_loads_right_after_gets_it_again_then_no_more() {
        let first = Instant::now();
        let mut waiting = Waiting::new("/mail?m=42".to_owned()).expect("a page of Lamio");
        assert_eq!(waiting.hand_over(first), script("/mail?m=42"));
        // The page was loaded again as the app came back: it gets the path too.
        assert_eq!(
            waiting.hand_over(first + Duration::from_secs(3)),
            script("/mail?m=42")
        );
        assert_eq!(waiting.hand_over(first + AGAIN), script("/mail?m=42"));
        // A reload later on opens nothing, and the time is not pushed back by the second page.
        assert_eq!(
            waiting.hand_over(first + AGAIN + Duration::from_secs(1)),
            None
        );
        assert_eq!(waiting.hand_over(first + Duration::from_secs(3600)), None);
    }
}
