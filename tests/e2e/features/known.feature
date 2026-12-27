@known
Feature: Outstanding acceptance criteria awaiting fixes

  Background:
    Given a private trip with an owner
    And Rahul joins as a member

  @batch3
  Scenario: Missing descriptions have visible validation
    When Rahul submits an expense without a description
    Then the form explains the missing description
