import Foundation
import Testing
@testable import KioskCore

// The flow rules (brief 6, K5), as Try it has them (kiosk-try.ts). Every
// name is invented.

private func button(_ json: String) throws -> KioskButton {
    try JSONDecoder().decode(KioskButton.self, from: Data(json.utf8))
}

private func asking(_ json: String) throws -> AskingButton {
    try #require(AskingButton(try button(json)))
}

private func field(_ id: Int, _ type: String, required: Bool = true, options: [String]? = nil) -> String {
    let choices = options.map { #","options":[\#($0.map { "\"\($0)\"" }.joined(separator: ","))]"# } ?? ""
    return #"{"type":"\#(type)","id":\#(id),"title":"Question \#(id)","placeholder":null,"required":\#(required)\#(choices)}"#
}

private let checkIn = """
{"type":"CHECK_IN","id":1,"label":"Visiting","description":"Find who you're seeing","iconPreset":"PEOPLE",
 "thanksHeader":"Thanks","thanksBody":"Take a seat.","returningVisitors":false,"hostScope":"BOTH",
 "fields":[\(field(10, "FULL_NAME")),\(field(11, "COMPANY", required: false)),\(field(12, "HOST")),
           \(field(13, "NUMBER", required: false)),\(field(14, "CHOICE", options: ["Car", "Truck"]))]}
"""

private func delivery(directions: String? = "Round the back.", photo: String? = nil) -> String {
    let text = directions.map { "\"\($0)\"" } ?? "null"
    let photoUrl = photo.map { "\"\($0)\"" } ?? "null"
    return """
    {"type":"DELIVERY","id":2,"label":"Delivery","description":"Dropping something off","iconPreset":"PACKAGE",
     "thanksHeader":"Thanks","thanksBody":"Leave it at the desk.","returningVisitors":false,"hostScope":"PEOPLE",
     "deliveryDirections":\(text),"directionsPhotoUrl":\(photoUrl),
     "couriers":[{"id":5,"name":"Example Freight","routing":"DISPATCH","logoUrl":null},
                 {"id":6,"name":"Example Food","routing":"RECIPIENT","logoUrl":"/api/kiosk/images/9"}],
     "fields":[\(field(20, "COURIER")),\(field(21, "HOST")),\(field(22, "TEXT", required: false))]}
    """
}

private let freight = KioskCourier(id: 5, name: "Example Freight", routing: .DISPATCH, logoUrl: nil)
private let food = KioskCourier(id: 6, name: "Example Food", routing: .RECIPIENT, logoUrl: "/api/kiosk/images/9")

@Test("A sign-in button asks every question, in order, then signs in")
func checkInFlow() throws {
    let button = try asking(checkIn)
    var visit = Visit(button: button, signInKey: "key-for-this-visit-1")
    #expect(visit.askedQuestions.map(\.id) == [10, 11, 12, 13, 14])
    #expect(visit.firstStep == .question(index: 0))
    #expect(visit.step(of: 0) == (1, 5))

    let q = visit.askedQuestions
    #expect(visit.answer(q[0], with: .typed("Sam Visitor")) == .question(index: 1))
    #expect(visit.answer(q[1], with: nil) == .question(index: 2))
    #expect(visit.answer(q[2], with: .host(.person(id: 7, name: "Alex Example"))) == .question(index: 3))
    #expect(visit.answer(q[3], with: .typed("2.5")) == .question(index: 4))
    #expect(visit.answer(q[4], with: .choice("Truck")) == .signIn)

    let request = visit.signInRequest
    #expect(request.signInKey == "key-for-this-visit-1")
    #expect(request.buttonId == 1)
    #expect(request.answers == [
        .FULL_NAME(.init(_type: .FULL_NAME, fieldId: 10, value: "Sam Visitor")),
        .HOST(.init(_type: .HOST, fieldId: 12, host: .PERSON(.init(kind: .PERSON, personId: 7)))),
        .NUMBER(.init(_type: .NUMBER, fieldId: 13, value: 2.5)),
        .CHOICE(.init(_type: .CHOICE, fieldId: 14, value: "Truck")),
    ])
}

@Test("A delivery asks who it's for only after a courier that goes to them (D66)")
func deliveryAsksHostAfterRecipientCourier() throws {
    var visit = Visit(button: try asking(delivery()))
    #expect(visit.askedQuestions.map(\.id) == [20, 22])
    #expect(visit.step(of: 0) == (1, 2))

    let courierQuestion = visit.askedQuestions[0]
    #expect(visit.answer(courierQuestion, with: .courier(food)) == .question(index: 1))
    #expect(visit.askedQuestions.map(\.id) == [20, 21, 22])
    #expect(visit.step(of: 1) == (2, 3))
    let host = visit.askedQuestions[1]
    #expect(visit.answer(host, with: .host(.department(id: 3, name: "Workshop"))) == .question(index: 2))
    #expect(visit.answer(visit.askedQuestions[2], with: nil) == .signIn)
    #expect(visit.dispatchCourier == nil)
    #expect(visit.signInRequest.answers.count == 2)
}

@Test("Going back and picking a dispatch courier drops who it was for")
func dispatchDropsHost() throws {
    var visit = Visit(button: try asking(delivery()))
    let courierQuestion = visit.askedQuestions[0]
    _ = visit.answer(courierQuestion, with: .courier(food))
    _ = visit.answer(visit.askedQuestions[1], with: .host(.person(id: 7, name: "Alex Example")))
    #expect(visit.answer(courierQuestion, with: .courier(freight)) == .question(index: 1))
    #expect(visit.askedQuestions.map(\.id) == [20, 22])
    #expect(visit.answers[21] == nil)
    #expect(visit.answer(visit.askedQuestions[1], with: .typed("Two boxes")) == .directions(freight))
    #expect(visit.signInRequest.answers == [
        .COURIER(.init(_type: .COURIER, fieldId: 20, courierId: 5)),
        .TEXT(.init(_type: .TEXT, fieldId: 22, value: "Two boxes")),
    ])
}

@Test("Directions show for text, a photo, or both, and not without either")
func directions() throws {
    for (text, photo, shows) in [
        ("Round the back.", nil, true), (nil, "/api/kiosk/images/4", true),
        ("Round the back.", "/api/kiosk/images/4", true), (nil, nil, false), ("", nil, false),
    ] as [(String?, String?, Bool)] {
        var visit = Visit(button: try asking(delivery(directions: text, photo: photo)))
        _ = visit.answer(visit.askedQuestions[0], with: .courier(freight))
        let next = visit.answer(visit.askedQuestions[1], with: nil)
        #expect(next == (shows ? .directions(freight) : .signIn))
    }
}

@Test("A button that asks nothing goes straight to the sign-in; sign-out asks nothing at all")
func nothingAsked() throws {
    let empty = try asking("""
    {"type":"NOTIFY","id":3,"label":"Contractor","description":"Here for work","iconPreset":null,
     "thanksHeader":"Thanks","thanksBody":"","returningVisitors":false,"fields":[]}
    """)
    #expect(Visit(button: empty).firstStep == .signIn)
    let signOut = try button("""
    {"type":"SIGN_OUT","id":4,"label":"Leaving","description":null,"iconPreset":"SIGN_OUT",
     "thanksHeader":"Goodbye","thanksBody":"Thanks for visiting."}
    """)
    #expect(AskingButton(signOut) == nil)
}

@Test("Each visit has its own key, the same however often it's sent (D76)")
func signInKeys() throws {
    let button = try asking(checkIn)
    let visit = Visit(button: button)
    #expect(visit.signInRequest.signInKey == visit.signInRequest.signInKey)
    #expect(Visit(button: button).signInKey != visit.signInKey)
    #expect(visit.signInKey.range(of: "^[A-Za-z0-9_-]{16,64}$", options: .regularExpression) != nil)
}

@Test("A photo goes in the sign-in as base64; a kept one by name")
func photos() throws {
    let question = Question(id: 30, kind: .photo, title: "Your photo", required: true)
    let taken = Visit.kioskAnswer(question, .photo(.taken(jpeg: Data([0xFF, 0xD8]))))
    let json = String(decoding: try JSONEncoder().encode(taken), as: UTF8.self)
    #expect(json.contains(#""jpeg":"\/9g=""#) || json.contains(#""jpeg":"/9g=""#))
    #expect(Visit.kioskAnswer(question, .photo(.kept)) == .PHOTO(.init(_type: .PHOTO, fieldId: 30, photo: .KEPT(.init(kind: .KEPT)))))
    #expect(Visit.kioskAnswer(question, .typed("not a photo")) == nil)
}

@Test("Thanks says who was told (D94)")
func whoWasTold() {
    func told(_ count: Int, _ name: String?) -> WhoWasTold {
        WhoWasTold(.init(visitId: 1, hostName: "Alex Example", toldCount: count, toldFirstName: name))
    }
    #expect(told(1, "Alex") == .one(firstName: "Alex"))
    #expect(told(3, nil) == .someone)
    #expect(told(1, nil) == .someone)
    #expect(told(0, nil) == .nobody)
}

@Test("Names as the kiosk shows them")
func shortNames() {
    #expect(shortName("Sam Visitor") == "Sam V.")
    #expect(shortName("  Sam  de la Visitor ") == "Sam V.")
    #expect(shortName("Sam") == "Sam")
    #expect(shortName("   ") == "Visitor")
}

@Test("The email answer, for a returning visitor")
func emailAnswer() throws {
    let button = try asking("""
    {"type":"CHECK_IN","id":1,"label":"Visiting","description":"Find who you're seeing","iconPreset":null,
     "thanksHeader":"Thanks","thanksBody":"","returningVisitors":true,"hostScope":"PEOPLE",
     "fields":[\(field(40, "EMAIL")),\(field(41, "FULL_NAME")),\(field(42, "HOST"))]}
    """)
    var visit = Visit(button: button)
    #expect(visit.email == nil)
    _ = visit.answer(visit.askedQuestions[0], with: .typed("sam@example.com"))
    #expect(visit.email == "sam@example.com")
}
