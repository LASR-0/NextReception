import Foundation

// Checking a typed answer before Next (brief 6, K6), by the rules the API
// takes it by (the contract's answer schemas), so a visitor hears about a
// mistake on the question rather than after sending. The API still checks
// everything; its refusal names the question if this ever disagrees.
// Tests/KioskCoreTests/answer-cases.json holds examples that the contract's
// own tests run through zod and these tests through this, so they agree.

/// Why a typed answer can't be used, in words for the question screen.
public enum AnswerProblem: Error, Equatable, Sendable {
    case required
    case tooLong(max: Int)
    case lineBreak
    case controlCharacter
    case invisibleCharacter
    case notEmail
    case notPhone
    case notNumber
    case numberTooBig
    case notDate

    public var sentence: String {
        switch self {
        case .required:
            return "This one needs an answer."
        case let .tooLong(max):
            return "That's too long. Keep it to \(max) characters."
        case .lineBreak:
            return "Keep it to one line."
        case .controlCharacter, .invisibleCharacter:
            return "This has a character in it that can't be shown. Type it again rather than pasting it."
        case .notEmail:
            return "This isn't an email address."
        case .notPhone:
            return "A phone number is 6 to 15 digits, with spaces, brackets, dashes or a leading + if you like."
        case .notNumber:
            return "This needs a number."
        case .numberTooBig:
            return "That number is too big."
        case .notDate:
            return "Pick a day from 1900 to 2100."
        }
    }
}

/// The contract's limits (ANSWER_TEXT_LIMITS, ANSWER_NUMBER_MAX), checked
/// against openapi.json by the tests.
public enum AnswerLimits {
    public static let name = 100
    public static let email = 254
    public static let phone = 30
    public static let text = 500
    public static let numberMax = 999_999_999.0
}

public enum AnswerCheck {
    /// A typed answer as the API takes it: what's kept (nil: left
    /// unanswered, which only an optional question allows), or why not.
    /// Text is trimmed; an email is kept lowercased.
    public static func typed(
        _ kind: Question.Kind,
        _ text: String,
        required: Bool
    ) -> Result<String?, AnswerProblem> {
        let value = trimmed(text)
        if value.isEmpty {
            return required ? .failure(.required) : .success(nil)
        }
        switch kind {
        case .fullName, .company:
            return plain(value, max: AnswerLimits.name)
        case .text:
            return plain(value, max: AnswerLimits.text)
        case .email:
            let lowered = value.lowercased()
            if lowered.unicodeScalars.count > AnswerLimits.email { return .failure(.tooLong(max: AnswerLimits.email)) }
            return isEmail(lowered) ? .success(lowered) : .failure(.notEmail)
        case .phone:
            if case let .failure(problem) = plain(value, max: AnswerLimits.phone) { return .failure(problem) }
            let digits = value.filter(\.isASCII).filter(\.isNumber).count
            return isPhone(value) && (6...15).contains(digits) ? .success(value) : .failure(.notPhone)
        case .number:
            guard let number = number(value) else { return .failure(.notNumber) }
            return abs(number) <= AnswerLimits.numberMax ? .success(value) : .failure(.numberTooBig)
        default:
            return .success(value)
        }
    }

    /// A day from the date picker as the API takes it (YYYY-MM-DD, a real
    /// day from 1900 to 2100), or nil.
    public static func date(year: Int, month: Int, day: Int) -> String? {
        guard (1900...2100).contains(year), (1...12).contains(month), day >= 1 else { return nil }
        let days = [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
        guard day <= days else { return nil }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    // MARK: The rules

    /// What JavaScript's trim() takes off: white space, line breaks and the
    /// byte order mark.
    static func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(["\u{FEFF}"]))
    }

    private static let lineBreaks: Set<Unicode.Scalar> = ["\n", "\r", "\u{85}", "\u{2028}", "\u{2029}"]

    /// Shown but changing nothing visible (D62): direction marks, overrides
    /// and isolates, and zero-width and invisible characters.
    private static func isInvisible(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x061C, 0x200B...0x200F, 0x202A...0x202E, 0x2060...0x2064, 0x2066...0x2069, 0xFEFF:
            return true
        default:
            return false
        }
    }

    /// Plain text on one line, at most `max` characters as zod counts them:
    /// Unicode code points, so an emoji is one and an accent typed apart from
    /// its letter is another.
    static func plain(_ value: String, max: Int) -> Result<String?, AnswerProblem> {
        if value.unicodeScalars.count > max { return .failure(.tooLong(max: max)) }
        let scalars = value.unicodeScalars
        if scalars.contains(where: lineBreaks.contains) { return .failure(.lineBreak) }
        if scalars.contains(where: { $0.properties.generalCategory == .control }) {
            return .failure(.controlCharacter)
        }
        if scalars.contains(where: isInvisible) { return .failure(.invisibleCharacter) }
        return .success(value)
    }

    /// zod's email pattern, as the API checks it.
    static func isEmail(_ value: String) -> Bool {
        value.range(
            of: #"^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$"#,
            options: .regularExpression
        ) != nil
    }

    /// Digits, spaces, brackets and dashes, with a leading + if wanted.
    static func isPhone(_ value: String) -> Bool {
        value.range(of: #"^\+?[0-9 ()-]+$"#, options: .regularExpression) != nil
    }

    /// A number as typed on the number pad: digits, a decimal point, a
    /// leading minus.
    static func number(_ value: String) -> Double? {
        guard value.range(of: #"^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$"#, options: .regularExpression) != nil else {
            return nil
        }
        return Double(value)
    }

    private static func isLeap(_ year: Int) -> Bool {
        (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
    }
}
