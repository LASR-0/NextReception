import Foundation
import Testing
@testable import KioskCore

// The answer checks (brief 6, K6) against the API's own rules: the shared
// cases the contract's tests run through zod, and the limits in openapi.json.

private let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()

private struct Cases: Decodable {
    struct Case: Decodable, CustomTestStringConvertible {
        let type: String
        let typed: String
        let kept: String?
        let problem: String?
        var testDescription: String { "\(type) \(typed.prefix(24))" }
    }
    let cases: [Case]
}

private let cases: [Cases.Case] = {
    let data = try! Data(contentsOf: here.appendingPathComponent("answer-cases.json"))
    return try! JSONDecoder().decode(Cases.self, from: data).cases
}()

private func name(_ problem: AnswerProblem) -> String {
    switch problem {
    case .required: return "required"
    case .tooLong: return "tooLong"
    case .lineBreak: return "lineBreak"
    case .controlCharacter: return "controlCharacter"
    case .invisibleCharacter: return "invisibleCharacter"
    case .notEmail: return "notEmail"
    case .notPhone: return "notPhone"
    case .notNumber: return "notNumber"
    case .numberTooBig: return "numberTooBig"
    case .notDate: return "notDate"
    }
}

@Test("Each typed answer is kept or refused as the API would", arguments: cases)
private func sharedCases(_ example: Cases.Case) throws {
    let kind = try #require(Question.Kind(rawValue: example.type))
    switch AnswerCheck.typed(kind, example.typed, required: true) {
    case let .success(kept):
        #expect(kept == example.kept)
        #expect(example.problem == nil)
    case let .failure(problem):
        #expect(example.kept == nil)
        #expect(name(problem) == example.problem)
    }
}

@Test("Left empty: an optional question is unanswered, a required one says so")
func emptyAnswers() {
    #expect(AnswerCheck.typed(.company, "   ", required: false) == .success(nil))
    #expect(AnswerCheck.typed(.fullName, " \n ", required: true) == .failure(.required))
}

@Test("The limits are the contract's")
func limitsFromTheContract() throws {
    let contract = here.appendingPathComponent("../../Sources/KioskCore/openapi.json").standardizedFileURL
    let document = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: contract)) as? [String: Any]
    )
    let schemas = try #require((document["components"] as? [String: Any])?["schemas"] as? [String: Any])
    func value(_ schema: String) throws -> [String: Any] {
        let properties = try #require((schemas[schema] as? [String: Any])?["properties"] as? [String: Any])
        return try #require(properties["value"] as? [String: Any])
    }
    #expect(try value("KioskNameAnswer")["maxLength"] as? Int == AnswerLimits.name)
    #expect(try value("KioskTextAnswer")["maxLength"] as? Int == AnswerLimits.text)
    #expect(try value("KioskEmailAnswer")["maxLength"] as? Int == AnswerLimits.email)
    #expect(try value("KioskPhoneAnswer")["maxLength"] as? Int == AnswerLimits.phone)
    #expect(try value("KioskPhoneAnswer")["pattern"] as? String == #"^\+?[\d ()-]+$"#)
    #expect(try value("KioskNumberAnswer")["maximum"] as? Double == AnswerLimits.numberMax)
    #expect(try value("KioskNumberAnswer")["minimum"] as? Double == -AnswerLimits.numberMax)
}

@Test("A day from the date picker, as the API takes it")
func dates() {
    #expect(AnswerCheck.date(year: 2026, month: 12, day: 8) == "2026-12-08")
    #expect(AnswerCheck.date(year: 2028, month: 2, day: 29) == "2028-02-29")
    #expect(AnswerCheck.date(year: 2026, month: 2, day: 29) == nil)
    #expect(AnswerCheck.date(year: 1900, month: 2, day: 29) == nil)
    #expect(AnswerCheck.date(year: 2000, month: 2, day: 29) == "2000-02-29")
    #expect(AnswerCheck.date(year: 1899, month: 12, day: 31) == nil)
    #expect(AnswerCheck.date(year: 2101, month: 1, day: 1) == nil)
    #expect(AnswerCheck.date(year: 2026, month: 13, day: 1) == nil)
}

@Test("Every problem has a sentence that ends in a full stop")
func sentences() {
    let all: [AnswerProblem] = [
        .required, .tooLong(max: 100), .lineBreak, .controlCharacter, .invisibleCharacter,
        .notEmail, .notPhone, .notNumber, .numberTooBig, .notDate,
    ]
    for problem in all {
        #expect(problem.sentence.hasSuffix("."))
        #expect(problem.sentence.first?.isUppercase == true)
    }
    #expect(AnswerProblem.tooLong(max: 100).sentence == "That's too long. Keep it to 100 characters.")
}
