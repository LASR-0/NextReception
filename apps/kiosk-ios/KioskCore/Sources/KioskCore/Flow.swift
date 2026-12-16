import Foundation

// A visitor's way through a button (brief 6, K5): which questions are
// asked, in what order, what the step counter says, when directions show,
// and the sign-in the answers make. The same rules as the dashboard's Try
// it (apps/dashboard/src/kiosk-try.ts), which the API's sign-in checks
// agree with (lead 8). Nothing here is kept beyond the visit or logged.

public typealias KioskButton = Components.Schemas.KioskButton
public typealias KioskCourier = Components.Schemas.KioskCourier
public typealias HostScope = Components.Schemas.HostScope

/// A question, whatever its type.
public struct Question: Equatable, Sendable {
    public enum Kind: String, Sendable, CaseIterable {
        case fullName = "FULL_NAME"
        case company = "COMPANY"
        case email = "EMAIL"
        case phone = "PHONE"
        case text = "TEXT"
        case number = "NUMBER"
        case yesNo = "YES_NO"
        case choice = "CHOICE"
        case date = "DATE"
        case host = "HOST"
        case courier = "COURIER"
        case photo = "PHOTO"

        /// Whether it's answered by typing, on the keyboard.
        public var isTyped: Bool {
            switch self {
            case .fullName, .company, .email, .phone, .text, .number: return true
            default: return false
            }
        }
    }

    public let id: Int
    public let kind: Kind
    public let title: String
    public let placeholder: String?
    public let required: Bool
    /// A choice question's answers; empty for the rest.
    public let options: [String]

    public init(id: Int, kind: Kind, title: String, placeholder: String? = nil, required: Bool, options: [String] = []) {
        self.id = id
        self.kind = kind
        self.title = title
        self.placeholder = placeholder
        self.required = required
        self.options = options
    }

    init(_ field: Components.Schemas.KioskField) {
        func simple(_ kind: Kind, _ f: Components.Schemas.KioskSimpleField) -> Question {
            Question(id: f.id, kind: kind, title: f.title, placeholder: f.placeholder, required: f.required)
        }
        switch field {
        case let .CHOICE(f):
            self = Question(
                id: f.id, kind: .choice, title: f.title, placeholder: f.placeholder,
                required: f.required, options: f.options
            )
        case let .COMPANY(f): self = simple(.company, f)
        case let .COURIER(f): self = simple(.courier, f)
        case let .DATE(f): self = simple(.date, f)
        case let .EMAIL(f): self = simple(.email, f)
        case let .FULL_NAME(f): self = simple(.fullName, f)
        case let .HOST(f): self = simple(.host, f)
        case let .NUMBER(f): self = simple(.number, f)
        case let .PHONE(f): self = simple(.phone, f)
        case let .PHOTO(f): self = simple(.photo, f)
        case let .TEXT(f): self = simple(.text, f)
        case let .YES_NO(f): self = simple(.yesNo, f)
        }
    }
}

/// A button that asks questions: any but sign-out.
public struct AskingButton: Equatable, Sendable {
    public enum Kind: Sendable { case checkIn, notify, delivery }

    public let id: Int
    public let kind: Kind
    public let label: String
    public let questions: [Question]
    public let returningVisitors: Bool
    public let thanksHeader: String
    public let thanksBody: String
    /// Who the host question searches, on a sign-in or delivery button.
    public let hostScope: HostScope?
    /// A delivery's couriers, in order.
    public let couriers: [KioskCourier]
    /// A delivery's directions for dispatch couriers: text, a photo, or both.
    public let deliveryDirections: String?
    public let directionsPhotoUrl: String?

    /// Nil for the sign-out button, which asks nothing.
    public init?(_ button: KioskButton) {
        switch button {
        case let .CHECK_IN(b):
            self.init(
                id: b.id, kind: .checkIn, label: b.label, fields: b.fields,
                returningVisitors: b.returningVisitors, thanksHeader: b.thanksHeader,
                thanksBody: b.thanksBody, hostScope: b.hostScope
            )
        case let .NOTIFY(b):
            self.init(
                id: b.id, kind: .notify, label: b.label, fields: b.fields,
                returningVisitors: b.returningVisitors, thanksHeader: b.thanksHeader,
                thanksBody: b.thanksBody
            )
        case let .DELIVERY(b):
            self.init(
                id: b.id, kind: .delivery, label: b.label, fields: b.fields,
                returningVisitors: b.returningVisitors, thanksHeader: b.thanksHeader,
                thanksBody: b.thanksBody, hostScope: b.hostScope, couriers: b.couriers,
                deliveryDirections: b.deliveryDirections, directionsPhotoUrl: b.directionsPhotoUrl
            )
        case .SIGN_OUT:
            return nil
        }
    }

    private init(
        id: Int, kind: Kind, label: String, fields: [Components.Schemas.KioskField],
        returningVisitors: Bool, thanksHeader: String, thanksBody: String,
        hostScope: HostScope? = nil, couriers: [KioskCourier] = [],
        deliveryDirections: String? = nil, directionsPhotoUrl: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.label = label
        self.questions = fields.map(Question.init)
        self.returningVisitors = returningVisitors
        self.thanksHeader = thanksHeader
        self.thanksBody = thanksBody
        self.hostScope = hostScope
        self.couriers = couriers
        self.deliveryDirections = deliveryDirections
        self.directionsPhotoUrl = directionsPhotoUrl
    }

    /// Whether a dispatch courier's driver sees directions before Thanks.
    public var hasDirections: Bool {
        (deliveryDirections.map { !$0.isEmpty } ?? false) || directionsPhotoUrl != nil
    }
}

/// Who a visitor picked in "Who are you here to see?".
public enum HostPick: Equatable, Sendable {
    case person(id: Int, name: String)
    case department(id: Int, name: String)

    public var name: String {
        switch self {
        case let .person(_, name), let .department(_, name): return name
        }
    }

    public init(_ result: Components.Schemas.KioskHostResult) {
        switch result {
        case let .PERSON(person): self = .person(id: person.personId, name: person.name)
        case let .DEPARTMENT(department): self = .department(id: department.departmentId, name: department.name)
        }
    }
}

/// The visitor's photo: one just taken, or a returning visitor's kept one.
public enum PhotoPick: Equatable, Sendable {
    case taken(jpeg: Data)
    case kept
}

/// An answer, by its question's kind.
public enum Answer: Equatable, Sendable {
    /// A typed answer, as kept after K6's checks (trimmed; a number as typed).
    case typed(String)
    case yesNo(Bool)
    case choice(String)
    /// A calendar day, YYYY-MM-DD.
    case date(String)
    case host(HostPick)
    case courier(KioskCourier)
    case photo(PhotoPick)
}

/// What comes after a question.
public enum NextStep: Equatable, Sendable {
    /// The asked question at this place.
    case question(index: Int)
    /// A dispatch courier's directions, then the sign-in.
    case directions(KioskCourier)
    /// Everything's answered: send the sign-in.
    case signIn
}

/// One visitor's way through a button, from choosing it to the sign-in.
public struct Visit: Equatable, Sendable {
    public let button: AskingButton
    /// This visit's key (D76): the same for every retry of its sign-in, so a
    /// sign-in sent twice makes one visit.
    public let signInKey: String
    public private(set) var answers: [Int: Answer] = [:]

    public init(button: AskingButton, signInKey: String = UUID().uuidString) {
        self.button = button
        self.signInKey = signInKey
    }

    /// The questions asked, in order. A delivery asks who it's for only once
    /// the courier picked goes to the person picked (D66).
    public var askedQuestions: [Question] {
        guard button.kind == .delivery else { return button.questions }
        let toPerson = button.questions.contains { question in
            guard question.kind == .courier, case let .courier(courier)? = answers[question.id] else {
                return false
            }
            return courier.routing == .RECIPIENT
        }
        return button.questions.filter { $0.kind != .host || toPerson }
    }

    /// Where the visit starts: the first question, or straight to the end
    /// for a button that asks nothing.
    public var firstStep: NextStep {
        askedQuestions.isEmpty ? finish : .question(index: 0)
    }

    /// "Step 2 of 5": the question's place among those asked, counting from
    /// one, and how many are asked as things stand.
    public func step(of index: Int) -> (number: Int, of: Int) {
        (index + 1, askedQuestions.count)
    }

    /// Answers a question (nil: left unanswered) and says what comes next.
    /// A question no longer asked, such as who a delivery is for once the
    /// courier goes to dispatch, keeps no answer.
    public mutating func answer(_ question: Question, with answer: Answer?) -> NextStep {
        answers[question.id] = answer
        let asked = askedQuestions
        let askedIds = Set(asked.map(\.id))
        answers = answers.filter { askedIds.contains($0.key) }
        guard let at = asked.firstIndex(where: { $0.id == question.id }) else { return finish }
        return at + 1 < asked.count ? .question(index: at + 1) : finish
    }

    /// The end of the questions: directions for a dispatch courier when the
    /// button has some, else the sign-in.
    var finish: NextStep {
        if let courier = dispatchCourier, button.hasDirections {
            return .directions(courier)
        }
        return .signIn
    }

    /// The courier picked, when it goes to dispatch.
    public var dispatchCourier: KioskCourier? {
        guard button.kind == .delivery else { return nil }
        for question in button.questions {
            if case let .courier(courier)? = answers[question.id], courier.routing == .DISPATCH {
                return courier
            }
        }
        return nil
    }

    /// The typed answer to the email question, for a returning visitor.
    public var email: String? {
        for question in askedQuestions where question.kind == .email {
            if case let .typed(email)? = answers[question.id] { return email }
        }
        return nil
    }

    /// The sign-in the answers make: each asked question answered, in the
    /// button's order; one left unanswered is left out.
    public var signInRequest: Components.Schemas.KioskSignInRequest {
        .init(
            signInKey: signInKey,
            buttonId: button.id,
            answers: askedQuestions.compactMap { question in
                answers[question.id].flatMap { Self.kioskAnswer(question, $0) }
            }
        )
    }

    /// One answer as the contract takes it, or nil if it doesn't fit its
    /// question (which the screens don't allow).
    static func kioskAnswer(_ question: Question, _ answer: Answer) -> Components.Schemas.KioskAnswer? {
        let id = question.id
        switch (question.kind, answer) {
        case let (.fullName, .typed(value)):
            return .FULL_NAME(.init(_type: .FULL_NAME, fieldId: id, value: value))
        case let (.company, .typed(value)):
            return .COMPANY(.init(_type: .COMPANY, fieldId: id, value: value))
        case let (.email, .typed(value)):
            return .EMAIL(.init(_type: .EMAIL, fieldId: id, value: value))
        case let (.phone, .typed(value)):
            return .PHONE(.init(_type: .PHONE, fieldId: id, value: value))
        case let (.text, .typed(value)):
            return .TEXT(.init(_type: .TEXT, fieldId: id, value: value))
        case let (.number, .typed(value)):
            return Double(value).map { .NUMBER(.init(_type: .NUMBER, fieldId: id, value: $0)) }
        case let (.yesNo, .yesNo(value)):
            return .YES_NO(.init(_type: .YES_NO, fieldId: id, value: value))
        case let (.choice, .choice(value)):
            return .CHOICE(.init(_type: .CHOICE, fieldId: id, value: value))
        case let (.date, .date(value)):
            return .DATE(.init(_type: .DATE, fieldId: id, value: value))
        case let (.host, .host(.person(personId, _))):
            return .HOST(.init(_type: .HOST, fieldId: id, host: .PERSON(.init(kind: .PERSON, personId: personId))))
        case let (.host, .host(.department(departmentId, _))):
            return .HOST(.init(
                _type: .HOST, fieldId: id,
                host: .DEPARTMENT(.init(kind: .DEPARTMENT, departmentId: departmentId))
            ))
        case let (.courier, .courier(courier)):
            return .COURIER(.init(_type: .COURIER, fieldId: id, courierId: courier.id))
        case let (.photo, .photo(.taken(jpeg))):
            return .PHOTO(.init(_type: .PHOTO, fieldId: id, photo: .TAKEN(.init(kind: .TAKEN, jpeg: .init(jpeg)))))
        case (.photo, .photo(.kept)):
            return .PHOTO(.init(_type: .PHOTO, fieldId: id, photo: .KEPT(.init(kind: .KEPT))))
        default:
            return nil
        }
    }
}

/// Who the Thanks screen says was told (D94): no claim, no pronouns.
public enum WhoWasTold: Equatable, Sendable {
    /// One person: "Sam has been told you're here".
    case one(firstName: String)
    /// Several: "Someone has been told you're here".
    case someone
    /// Nobody could be told.
    case nobody

    public init(_ signIn: Components.Schemas.KioskSignIn) {
        if signIn.toldCount == 0 {
            self = .nobody
        } else if signIn.toldCount == 1, let name = signIn.toldFirstName, !name.isEmpty {
            self = .one(firstName: name)
        } else {
            self = .someone
        }
    }
}

/// First name and last initial, as the kiosk shows people: "Sam P.".
public func shortName(_ fullName: String) -> String {
    let words = fullName.split(whereSeparator: \.isWhitespace)
    guard let first = words.first else { return "Visitor" }
    guard words.count > 1, let last = words.last?.first else { return String(first) }
    return "\(first) \(last)."
}
