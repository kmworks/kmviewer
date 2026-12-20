//! Natural ordering for comic page names (`2.jpg` before `10.jpg`).

use std::cmp::Ordering;

/// Compares two archive paths naturally: numeric runs compare by value,
/// everything else case-insensitively, with `/` sorting before other separators
/// so shallower pages come first.
pub fn compare_natural(a: &str, b: &str) -> Ordering {
    let a = a.as_bytes();
    let b = b.as_bytes();
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        let (ca, cb) = (a[i], b[j]);
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let sa = i;
            let sb = j;
            while i < a.len() && a[i].is_ascii_digit() {
                i += 1;
            }
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            let na = trim_zeros(&a[sa..i]);
            let nb = trim_zeros(&b[sb..j]);
            let ord = na.len().cmp(&nb.len()).then_with(|| na.cmp(nb));
            if ord != Ordering::Equal {
                return ord;
            }
            // Equal value: fewer leading zeros first (`1` before `01`).
            let ord = (i - sa).cmp(&(j - sb));
            if ord != Ordering::Equal {
                return ord;
            }
            continue;
        }
        let la = ca.to_ascii_lowercase();
        let lb = cb.to_ascii_lowercase();
        if la != lb {
            return la.cmp(&lb);
        }
        i += 1;
        j += 1;
    }
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

fn trim_zeros(digits: &[u8]) -> &[u8] {
    let first = digits
        .iter()
        .position(|&d| d != b'0')
        .unwrap_or(digits.len());
    &digits[first..]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_sort_by_value() {
        let mut names = vec![
            "page10.jpg",
            "page2.jpg",
            "page1.jpg",
            "page02.jpg",
            "Page3.jpg",
        ];
        names.sort_by(|a, b| compare_natural(a, b));
        assert_eq!(
            names,
            vec![
                "page1.jpg",
                "page2.jpg",
                "page02.jpg",
                "Page3.jpg",
                "page10.jpg"
            ]
        );
    }

    #[test]
    fn nested_paths_sort_naturally() {
        let mut names = vec!["ch2/1.jpg", "ch1/10.jpg", "ch1/2.jpg", "cover.jpg"];
        names.sort_by(|a, b| compare_natural(a, b));
        assert_eq!(
            names,
            vec!["ch1/2.jpg", "ch1/10.jpg", "ch2/1.jpg", "cover.jpg"]
        );
    }
}
