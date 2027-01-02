Feature: Shared expense ledger and downloads

  Background:
    Given a private trip with an owner
    And Rahul joins as a member

  @smoke @ledger @exports @reporting
  Scenario: Edit a shared expense, settle once and export reports
    When Rahul records "Airport cab" for 5000
    And Owner records "Hotel booking" for 10000
    Then only the owner can manage both entries
    When Rahul changes the cab amount to 6000
    Then Rahul owes the owner 2000 and trip spending is 16000
    When Rahul records the settlement
    Then both accounts see zero balances and 16000 in spending
    And the three downloads agree on the trip, payments and settlement

  @ledger @exports @reporting
  Scenario: A settlement follows both members' display names after payment
    When Owner records "Cab" for 100
    And Rahul records the suggested payment from a fresh ledger
    And the payer and recipient both change their display names
    Then the history and downloads show the current names for the saved settlement

  @ledger @validation
  Scenario: Custom shares must add up before saving
    When Rahul enters a manual split with a missing rupee
    Then the mismatched split is rejected without writing
    When Rahul corrects the split to 70 and 30
    Then the owner owes Rahul 70

  @ledger
  Scenario: Deleting your own expense reverses its effect
    When Rahul records "Lunch" for 300
    And Rahul deletes "Lunch"
    Then the trip has no expenses or outstanding balances

  @visual @layout
  Scenario Outline: Trip controls fit the viewport
    When Rahul opens the ledger at <width> pixels wide
    Then primary actions are visible without horizontal page scrolling
    Examples:
      | width |
      | 390   |
      | 1280  |

  @reporting @exports
  Scenario: Three participants can read a long ledger on screen and in the PDF
    Given Priya joins as a member
    And the owner logs twelve three-way payments with a long participant name
    Then a phone and desktop show the ledger without overflowing
    And the downloaded PDF includes each payment exactly once across pages
