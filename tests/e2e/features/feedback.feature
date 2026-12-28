Feature: Form validation and group feedback

  Background:
    Given a private trip with an owner
    And Rahul joins as a member

  @validation
  Scenario: Missing descriptions have visible validation
    When Rahul submits an expense without a description
    Then the form explains the missing description
    And correcting the description saves exactly once

  @validation
  Scenario: Invalid fields are identified together and edits preserve the original
    When Rahul submits several invalid fields
    Then all invalid fields are explained and the first receives focus
    When Rahul fixes the fields and submits
    Then a blank edit is rejected until corrected

  @feedback
  Scenario: Invitation links stay in Active invites
    Given the owner opens the shared trip
    When the owner creates a member invitation for Priya
    Then returning home clears the owner notice and link
    When the owner opens the shared trip
    And Priya accepts the displayed invitation through REST
    Then returning home clears the owner notice and link

  @feedback
  Scenario: A settlement confirmation belongs to its trip
    When Owner records "Hotel" for 1000
    And Rahul records the suggested payment from a fresh ledger
    Then the settlement confirmation clears on return to the group list
