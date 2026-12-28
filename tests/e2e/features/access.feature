Feature: Trip access and role boundaries

  @smoke @access-control
  Scenario: An owner changes roles and archives a shared trip
    Given a private trip with an owner
    And Rahul joins as a member
    And Owner records "Hotel" for 1000
    When the owner promotes Rahul in Group Access
    Then Rahul can invite members but cannot remove the owner or archive
    When the owner archives the trip
    Then Rahul sees a read-only ledger with reports
    When the owner restores the trip
    Then Rahul can record expenses again

  @access-control
  Scenario: Revocation takes effect in an open browser
    Given a private trip with an owner
    And Rahul joins as an admin
    And Priya joins as a member
    When Rahul removes Priya while she has the trip open
    Then Priya sees the access notice and loses the trip
    And Priya cannot read the ledger or record a payment

  @api @smoke @access-control
  Scenario: Isolated accounts cannot cross trip or role boundaries
    Given a private trip with an owner
    And Rahul joins as an admin
    And Priya joins as a member
    Then the REST ledger shows names without account emails
    And an outsider cannot see the trip or its expenses
    And Rahul cannot remove the owner or invite an admin through REST
    And Priya cannot issue invitations or promote herself
    And the archived trip rejects new spending even from the owner
